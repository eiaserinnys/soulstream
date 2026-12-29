import { plannerErrorText } from '../../lib/planner-error';
import { canEditFolder, canStarFolder, isRegularFolder } from '../../lib/planner-access';
import { usePersistentDraft } from '../../hooks/usePersistentDraft';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform, Pressable, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { AppKeyboardAvoidingView } from '../AppKeyboardAvoidingView';
import { createApiClient, type ApiClient } from '../../api/client';
import { type PlannerFolder, plannerFolderDetailToSummary } from '../../api/plannerTypes';
import { usePlannerActions } from '../../hooks/usePlannerActions';
import { usePlannerContextMenus } from '../../hooks/usePlannerContextMenus';
import { usePlannerFolderDetail, usePlannerPageDetail } from '../../hooks/usePlannerReads';
import { selectPlannerFolder, usePlannerStore } from '../../store/plannerStore';
import { mergeServerDraft } from '../../lib/server-draft';
import { useDeviceType, useTokens } from '../../theme';
import { plannerDescriptionText } from '../../lib/planner-description-blocks';
import { useSessionStore } from '../../store/sessionStore';
import { SessionSuccessionHost } from './SessionSuccessionHost';
import { PanelHeaderButton, TabletPaneHeader } from '../split/TabletPaneHeader';
import { TabletHeaderSlotFill, useTabletHeaderSlot } from '../split/tabletHeaderSlot';
import { FolderSessionHistory } from './FolderSessionHistory';
import { FolderCards, type FolderCardsHandle } from './FolderCards';
import { useCardDisplay } from '../../hooks/useCardDisplay';
import { FolderWorkspaceList } from './FolderWorkspaceList';
import { GrowingMultilineInput } from './GrowingMultilineInput';
import { AppGlassCard } from '../AppGlassCard';
import { FolderBoardContent } from './FolderBoardContent';
import { TabletMarkdownEditor, type TabletMarkdownSaveAttempt } from './TabletMarkdownEditor';
import { FolderWorkspaceDetails } from './FolderWorkspaceDetails';
import { FolderContextSection } from './FolderContextSection';
import { NewFolderSheet } from './NewFolderSheet';
import { useFolderSettingsActions } from './folderSettingsActions';
import {
  coordinateFolderWorkspaceClose,
  plannerFolderTitleSaveCoordinator,
} from '../../lib/planner-folder-title-save';
import { captureAuthScope, useAuthScopeGeneration } from '../../lib/auth-scope';
import { makeFolderWorkspaceStyles } from './FolderWorkspace.styles';
import { FolderWorkspaceToggleActions } from './FolderWorkspaceToggleActions';
import { FolderWorkspaceSections } from './FolderWorkspaceSections';
import { PlannerForegroundCard } from './PlannerForegroundCard';
import { PlannerSectionHeader } from './PlannerSectionHeader';
import { folderPage, folderWorkspaceSummary } from './folderWorkspaceModel';
import type { FolderCardDisplay } from './CardBoardWorkspace';
import { useDuoBandOwnsPanelActions } from '../../navigation/duoSideBand';
import { useRegisterDuoRailOverride, type PhoneRailAction } from '../../navigation/phoneRailActions';

// Existing workspace exceeds 500 lines; this change only forwards the iPad board's controlled view option.
// Splitting unrelated title/description save lifecycles belongs to a separate change.

export function FolderWorkspace({
  api,
  folderPageId,
  folderId,
  active = true,
  onOpenSession,
  onClose,
  onTitleSaved,
  onOpenFolder,
  cardDisplay,
}: {
  api: ApiClient | null;
  folderPageId: string;
  folderId?: string;
  active?: boolean;
  onOpenSession?: (sessionId: string) => void;
  onClose?: () => void;
  onTitleSaved?: (title: string) => void;
  onOpenFolder?: (folderId: string, pageId: string, name: string) => void;
  cardDisplay?: FolderCardDisplay;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const tablet = useDeviceType() !== 'phone';
  const duo = useDuoBandOwnsPanelActions();
  const headerSlot = useTabletHeaderSlot();
  const styles = useMemo(() => makeFolderWorkspaceStyles(t), [t]);
  const tabletTitleLayout = useMemo(() => {
    const lineHeight = t.foundation.typography.navigation.lineHeight;
    return {
      minHeight: t.hitTarget.min,
      verticalPadding: (t.hitTarget.min - lineHeight) / 2,
    };
  }, [t]);
  const selector = useMemo(() => selectPlannerFolder(folderPageId), [folderPageId]);
  const storedFolderSummary = usePlannerStore(selector);
  const folders = useSessionStore((state) => state.catalog.folders);
  const catalogFolder = folders.find((candidate) => candidate.id === folderId)
    ?? folders.find((candidate) => candidate.projectPageId === folderPageId);
  const levels = useSessionStore((state) => state.catalog.folderLevels);
  const unavailable = catalogFolder?.archived === true || (levels !== undefined && !catalogFolder);
  useEffect(() => { if (unavailable) onClose?.(); }, [unavailable, onClose]);
  const planner = usePlannerFolderDetail(api, catalogFolder?.id ?? folderId ?? null, active && !unavailable);
  const pageDetail = usePlannerPageDetail(api, folderPageId, active && !unavailable && !!planner.data && planner.data.canOpenPage !== false);
  const folder = planner.data?.folder ?? catalogFolder;
  const regular = !folder || isRegularFolder(catalogFolder?.kind ? catalogFolder : folder);
  const starAllowed = canStarFolder(folder?.id ?? folderId ?? storedFolderSummary?.folderId ?? '');
  const renameAllowed = regular && canEditFolder(levels, folder?.id ?? '');
  const summary = useMemo(() => planner.data && folder?.projectPageId
    ? plannerFolderDetailToSummary(planner.data)
    : storedFolderSummary ?? (folder && folder.projectPageId
    ? folderWorkspaceSummary(
        folder,
        pageDetail.data?.page ?? folderPage(folder),
        pageDetail.data?.blocks ?? [],
      )
    : undefined), [folder, pageDetail.data, planner.data, storedFolderSummary]);
  const folderSummary = useMemo(() => {
    if (!summary || catalogFolder?.starred === undefined) return summary;
    return { ...summary, page: { ...summary.page,
      version: catalogFolder.projectPageVersion ?? summary.page.version,
      metadata: { ...summary.page.metadata, starred: catalogFolder.starred } } };
  }, [summary, catalogFolder]);
  const localCardDisplay = useCardDisplay(folderSummary?.folderId ?? folderId ?? folderPageId);
  const folderCardDisplay = cardDisplay ?? localCardDisplay;
  const folderCardsRef = useRef<FolderCardsHandle>(null);
  const scopeGeneration = useAuthScopeGeneration();
  const sessionNearEndRef = useRef<(() => void) | null>(null);
  const notifySessionNearEnd = useCallback(() => {
    sessionNearEndRef.current?.();
  }, []);
  const draftOwnerKey = `${scopeGeneration}\u0000${folderPageId}`;
  const scopedApi = useMemo(() => {
    if (!api) return null;
    const scope = captureAuthScope();
    return scope.serverUrl ? createApiClient(scope.serverUrl, { authScope: scope }) : null;
  }, [api, scopeGeneration]);
  const actions = usePlannerActions(scopedApi, scopeGeneration);
  const settingsActions = useFolderSettingsActions(scopedApi);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const menus = usePlannerContextMenus(api);
  const renameWorkspace = useCallback((_current: PlannerFolder, nextTitle: string) => {
    if (!folder) throw new Error(translate('app-planner:folder.loading'));
    return actions.renameFolder(folder.id, nextTitle);
  }, [actions.renameFolder, folder]);
  const [title, setTitle] = useState(folderSummary?.page.title ?? '');
  const [description, setDescription] = useState(() => plannerDescriptionText(folderSummary?.blocks ?? []));
  const draftFolderPageId = useRef(folderSummary?.page.id ?? folderPageId);
  const draftOwner = useRef(draftOwnerKey);
  const titleDraft = useRef(title);
  const descriptionDraft = useRef(description);
  const titleServer = useRef(title);
  const descriptionServer = useRef(description);
  const persistentDescription = usePersistentDraft('folder-description',
    [folder?.id ?? folderId ?? folderSummary?.folderId ?? folderPageId], descriptionServer.current);
  if (persistentDescription.ready && draftOwner.current === draftOwnerKey) descriptionDraft.current = persistentDescription.value;
  const nextDescriptionSaveToken = useRef(0);
  const latestDescriptionSaveAttempt = useRef<TabletMarkdownSaveAttempt | null>(null);
  const mounted = useRef(true);
  const [saving, setSaving] = useState(false);
  const [, setDescriptionServerRevision] = useState(0);
  const [editingPhoneTitle, setEditingPhoneTitle] = useState(false);
  const [editingTabletTitle, setEditingTabletTitle] = useState(false);
  const [successionId, setSuccessionId] = useState<string | null | undefined>(undefined);
  const [newFolderDraft, setNewFolderDraft] = useState<{ parentPageId: string } | null>(null);
  const togglePending = useRef(false);
  const runRailToggle = async () => {
    if (!folderSummary || togglePending.current) return;
    togglePending.current = true;
    try {
      await actions.setFolderStarred(folderSummary, folderSummary.page.metadata.starred !== true);
    } catch (error) {
      Alert.alert(translate('app-planner:folder.starFailed'), plannerErrorText(error));
    } finally { togglePending.current = false; }
  };
  const railActions: PhoneRailAction[] = [
    ...(onClose ? [{ id: 'back', label: translate(tablet ? 'app-planner:folder.closePanel' : 'app-shell:chatScreen.back'), icon: (tablet ? 'close' : 'chevron-back') as PhoneRailAction['icon'],
      onPress: () => coordinateFolderWorkspaceClose(folderSummary?.page.id ?? folderPageId, onClose) }] : []),
    ...(folderSummary && starAllowed ? [
      { id: 'starred', label: translate('app-planner:folder.important'), menuLabel: translate(folderSummary.page.metadata.starred === true ? 'app-planner:folder.removeImportant' : 'app-planner:folder.markImportant'), icon: (folderSummary.page.metadata.starred ? 'star' : 'star-outline') as PhoneRailAction['icon'], selected: folderSummary.page.metadata.starred === true, disabled: !scopedApi, onPress: () => { void runRailToggle(); } },
    ] : []),
    ...(folder?.projectPageId ? [{ id: 'menu', kind: 'menu' as const, label: translate('folders:workspace.menu'), icon: 'ellipsis-horizontal' as const,
      menuTitle: folder.name,
      menuItems: () => menus.projectMenuItems({ folder, projectPageId: folder.projectPageId!, onOpen: () => undefined, onCreateFolder: () => setNewFolderDraft({ parentPageId: folder.projectPageId! }) }),
      onPress: () => menus.openProjectMenu({ folder, projectPageId: folder.projectPageId!, onOpen: () => undefined, onCreateFolder: () => setNewFolderDraft({ parentPageId: folder.projectPageId! }) }) }] : []),
    { id: 'create', label: translate('app-shell:phoneCardHome.addDraftCard'), icon: 'add-outline', disabled: !folderSummary, onPress: () => folderCardsRef.current?.toggleCreate() },
    { id: 'completed', label: translate('cards:hideCompletedAndCancelled'), menuLabel: translate(folderCardDisplay.includeCompleted ? 'app-shell:phoneCardHome.hideCompletedCards' : 'app-shell:phoneCardHome.showCompletedCards'), icon: folderCardDisplay.includeCompleted ? 'eye-outline' : 'eye-off-outline', selected: !folderCardDisplay.includeCompleted,
      disabled: !folderSummary, onPress: () => folderCardDisplay.onChange(!folderCardDisplay.includeCompleted) },
  ];
  useRegisterDuoRailOverride(`folder-${folderPageId}`, duo && active, railActions, onClose ? 'replace' : 'prepend');

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (draftOwner.current !== draftOwnerKey) {
      draftOwner.current = draftOwnerKey;
      latestDescriptionSaveAttempt.current = null;
      const nextServerTitle = folderSummary?.page.title ?? '';
      const nextTitle = folderSummary
        ? plannerFolderTitleSaveCoordinator.preferredTitle(
            folderSummary.page.id,
            nextServerTitle,
            scopeGeneration,
          )
        : '';
      const nextDescription = plannerDescriptionText(folderSummary?.blocks ?? []);
      draftFolderPageId.current = folderSummary?.page.id ?? folderPageId;
      titleDraft.current = nextTitle;
      descriptionDraft.current = nextDescription;
      titleServer.current = nextServerTitle;
      applyCanonicalDescription(nextDescription);
      setTitle(nextTitle);
      setDescription(nextDescription);
      setSaving(false);
      setEditingPhoneTitle(false);
      setSuccessionId(undefined);
      setNewFolderDraft(null);
      return;
    }
    if (!folderSummary) {
      titleDraft.current = '';
      descriptionDraft.current = '';
      titleServer.current = '';
      applyCanonicalDescription('');
      setTitle('');
      setDescription('');
      setEditingPhoneTitle(false);
      return;
    }
    const serverTitle = folderSummary.page.title;
    const nextTitle = plannerFolderTitleSaveCoordinator.preferredTitle(
      folderSummary.page.id,
      serverTitle,
      scopeGeneration,
    );
    const nextDescription = plannerDescriptionText(folderSummary.blocks);
    if (draftFolderPageId.current !== folderSummary.page.id) {
      draftFolderPageId.current = folderSummary.page.id;
      titleDraft.current = nextTitle;
      descriptionDraft.current = nextDescription;
      titleServer.current = serverTitle;
      applyCanonicalDescription(nextDescription);
      setTitle(nextTitle);
      setDescription(nextDescription);
      setEditingPhoneTitle(false);
      return;
    }
    const retainedDraft = titleDraft.current === titleServer.current && nextTitle !== serverTitle
      ? nextTitle
      : titleDraft.current;
    const mergedTitle = mergeServerDraft(retainedDraft, titleServer.current, serverTitle);
    const mergedDescription = mergeServerDraft(
      descriptionDraft.current,
      descriptionServer.current,
      nextDescription,
    );
    titleDraft.current = mergedTitle.draft;
    descriptionDraft.current = mergedDescription.draft;
    titleServer.current = mergedTitle.server;
    applyCanonicalDescription(mergedDescription.server);
    setTitle(mergedTitle.draft);
    setDescription(mergedDescription.draft);
  }, [draftOwnerKey, scopeGeneration, folderSummary, folderPageId]);

  useEffect(() => {
    if (!persistentDescription.ready) return;
    descriptionDraft.current = persistentDescription.value;
    setDescription(persistentDescription.value);
  }, [persistentDescription.key, persistentDescription.value, persistentDescription.ready]);

  useEffect(() => {
    if (!folderSummary || !tablet) return undefined;
    return plannerFolderTitleSaveCoordinator.bind({
      scopeGeneration,
      folder: folderSummary,
      getDraft: () => titleDraft.current,
      getServerTitle: () => titleServer.current,
      save: renameWorkspace,
      onSaved: (submittedTitle) => {
        if (
          folderSummary.page.id === draftFolderPageId.current
          && draftOwner.current === draftOwnerKey
        ) titleServer.current = submittedTitle;
      },
      onError: (error) => {
        if (mounted.current && folderSummary.page.id === draftFolderPageId.current) {
          Alert.alert(translate('app-planner:folder.titleSaveFailed'), plannerErrorText(error));
        }
      },
    });
  }, [renameWorkspace, draftOwnerKey, scopeGeneration, tablet, folderSummary]);

  useEffect(() => {
    if (tablet) setEditingPhoneTitle(false);
  }, [tablet]);

  useEffect(() => {
    setEditingTabletTitle(false);
  }, [folderSummary?.page.id]);

  if (unavailable) return null;
  if (!folderSummary) {
    return <View style={styles.empty}><Text style={styles.emptyText}>{translate('app-planner:folder.loading')}</Text></View>;
  }

  const ownsDraft = draftOwner.current === draftOwnerKey;
  const visibleTitle = ownsDraft ? title : folderSummary.page.title;
  const currentServerDescription = plannerDescriptionText(folderSummary.blocks);
  const visibleDescription = ownsDraft ? persistentDescription.value : currentServerDescription;
  const visibleServerDescription = ownsDraft
    ? descriptionServer.current
    : currentServerDescription;
  function applyCanonicalDescription(canonicalDescription: string) {
    if (descriptionServer.current === canonicalDescription) return;
    descriptionServer.current = canonicalDescription;
    setDescriptionServerRevision((revision) => revision + 1);
  }
  const applyCanonicalTitle = (submittedOwner: string, canonicalTitle: string) => {
    if (draftOwner.current !== submittedOwner) return;
    titleDraft.current = canonicalTitle;
    titleServer.current = canonicalTitle;
    setTitle(canonicalTitle);
    onTitleSaved?.(canonicalTitle);
    setEditingPhoneTitle(false);
  };
  const save = async () => {
    if (!persistentDescription.ready) return;
    const submittedOwner = draftOwner.current;
    const submittedTitle = titleDraft.current.trim();
    const submittedDescription = descriptionDraft.current;
    setSaving(true);
    try {
      if (!submittedTitle) Alert.alert(translate('app-planner:folder.titleRequired'));
      else if (titleDraft.current !== titleServer.current) {
        if (submittedTitle !== titleServer.current.trim()) await renameWorkspace(folderSummary, submittedTitle);
        applyCanonicalTitle(submittedOwner, submittedTitle);
      }
      if (submittedDescription !== descriptionServer.current) {
        await actions.saveFolderDescription(folderSummary, submittedDescription);
        persistentDescription.clearIfMatches(submittedDescription);
        if (draftOwner.current === submittedOwner) {
          applyCanonicalDescription(submittedDescription);
        }
      }
    } catch (error) {
      if (draftOwner.current === submittedOwner) {
        Alert.alert(translate('app-planner:folder.saveFailed'), plannerErrorText(error));
      }
    } finally {
      if (draftOwner.current === submittedOwner) setSaving(false);
    }
  };
  const savePhoneTitle = async () => {
    const submittedOwner = draftOwner.current;
    const submittedTitle = titleDraft.current.trim();
    setSaving(true);
    try {
      if (!submittedTitle) {
        Alert.alert(translate('app-planner:folder.titleRequired'));
        return;
      }
      if (submittedTitle !== titleServer.current.trim()) await renameWorkspace(folderSummary, submittedTitle);
      applyCanonicalTitle(submittedOwner, submittedTitle);
    } catch (error) {
      if (draftOwner.current === submittedOwner) {
        Alert.alert(translate('app-planner:folder.titleSaveFailed'), plannerErrorText(error));
      }
    } finally {
      if (draftOwner.current === submittedOwner) setSaving(false);
    }
  };
  const cancelPhoneTitleEdit = () => {
    titleDraft.current = titleServer.current;
    setTitle(titleServer.current);
    setEditingPhoneTitle(false);
  };

  const queueTabletTitleSave = () => {
    plannerFolderTitleSaveCoordinator.enqueueLatest(folderSummary.page.id, scopeGeneration);
  };

  const requestClose = () => coordinateFolderWorkspaceClose(folderSummary.page.id, onClose);
  const toggleActions = (
    <FolderWorkspaceToggleActions
      key={folderSummary.page.id}
      starred={folderSummary.page.metadata.starred === true}
      showToggles={starAllowed}
      starredDisabled={!scopedApi}
      onToggleStarred={() => actions.setFolderStarred(
        folderSummary,
        folderSummary.page.metadata.starred !== true,
      )}
      onError={(_action, error) => Alert.alert(
        translate('app-planner:folder.starFailed'),
        plannerErrorText(error),
      )}
      onOpenMenu={folder?.projectPageId ? () => menus.openProjectMenu({
        folder,
        projectPageId: folder.projectPageId!,
        onOpen: () => undefined,
        onCreateFolder: () => setNewFolderDraft({ parentPageId: folder.projectPageId! }),
      }) : undefined}
    />
  );

  const tabletTitle = !renameAllowed ? <Text style={styles.tabletTitle}>{visibleTitle}</Text> : editingTabletTitle ? (
    <GrowingMultilineInput
      testID="task-workspace-tablet-title"
      autoFocus
      value={visibleTitle}
      onChangeText={(value) => {
        titleDraft.current = value;
        plannerFolderTitleSaveCoordinator.setDraft(folderSummary.page.id, value, scopeGeneration);
        setTitle(value);
      }}
      onBlur={() => {
        queueTabletTitleSave();
        setEditingTabletTitle(false);
      }}
      accessibilityLabel={translate('app-planner:folder.title')}
      style={[styles.tabletTitle, { marginTop: -tabletTitleLayout.verticalPadding }]}
      minHeight={tabletTitleLayout.minHeight}
      maxHeight={Number.POSITIVE_INFINITY}
      verticalPadding={tabletTitleLayout.verticalPadding}
    />
  ) : (
    <Pressable
      testID="task-workspace-tablet-title-read"
      accessibilityRole="button"
      accessibilityLabel={visibleTitle ? translate('app-planner:folder.titleNamed', { title: visibleTitle }) : translate('app-planner:folder.title')}
      accessibilityHint={translate('app-planner:folder.editNameHint')}
      style={[styles.tabletTitleRead, {
        minHeight: t.hitTarget.min,
        paddingVertical: tabletTitleLayout.verticalPadding,
        marginTop: -tabletTitleLayout.verticalPadding,
      }]}
      onPress={() => setEditingTabletTitle(true)}
    >
      <Text
        testID="task-workspace-tablet-title-text"
        numberOfLines={3}
        lineBreakStrategyIOS="hangul-word"
        ellipsizeMode="tail"
        style={styles.tabletTitle}
      >
        {visibleTitle}
      </Text>
    </Pressable>
  );

  const saveTabletDescription = async (submittedDescription: string,
    editorAttempt: Readonly<TabletMarkdownSaveAttempt>) => {
    const attempt = {
      ownerKey: editorAttempt.ownerKey,
      token: nextDescriptionSaveToken.current + 1,
    };
    nextDescriptionSaveToken.current = attempt.token;
    latestDescriptionSaveAttempt.current = attempt;
    if (!persistentDescription.ready || submittedDescription === descriptionServer.current) return;
    const submittedFolderPageId = folderSummary.page.id;
    const ownsAttempt = () => {
      const latest = latestDescriptionSaveAttempt.current;
      return draftOwner.current === attempt.ownerKey
        && draftFolderPageId.current === submittedFolderPageId
        && latest?.ownerKey === attempt.ownerKey
        && latest.token === attempt.token;
    };
    try {
      await actions.saveFolderDescription(folderSummary, submittedDescription);
      persistentDescription.clearIfMatches(submittedDescription);
      if (ownsAttempt()) applyCanonicalDescription(submittedDescription);
    } catch (error) {
      if (ownsAttempt()) {
        Alert.alert(translate('app-planner:folder.descriptionSaveFailed'), plannerErrorText(error));
      }
      throw error;
    }
  };

  const parentFolder = folders.find((candidate) => candidate.id === folder?.parentFolderId);
  return (
    <AppKeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.container}>
      {tablet && headerSlot ? (
        <TabletHeaderSlotFill slot={headerSlot} title={tabletTitle} actions={toggleActions} />
      ) : tablet ? (
        <TabletPaneHeader testID="task-workspace-tablet-header" style={styles.tabletHeader} twoLine={{
          title: tabletTitle,
          leading: !duo && onClose ? <PanelHeaderButton testID="task-workspace-close" icon="close"
            color={t.colors.textMuted} accessibilityLabel={translate('app-planner:folder.closePanel')} onPress={requestClose} /> : null,
          actions: !duo ? toggleActions : null,
        }} />
      ) : <TabletPaneHeader testID="task-workspace-phone-header" style={styles.tabletHeader} twoLine={{
        leading: !duo && onClose ? <PanelHeaderButton icon="chevron-back" accessibilityLabel={translate('app-shell:tabNavigation.back')} onPress={requestClose} /> : null,
        actions: !duo ? toggleActions : null,
        title: <Text testID="task-workspace-phone-title" style={styles.tabletTitle} numberOfLines={3} lineBreakStrategyIOS="hangul-word" ellipsizeMode="tail">{visibleTitle}</Text>,
      }} />}
      <FolderWorkspaceList scrollMemoryKey={JSON.stringify(['folder', folderPageId, 'sessions'])} api={api} folderId={folderSummary.folderId} active={active} cardDisplay={folderCardDisplay} onOpenSession={onOpenSession} onNearEnd={notifySessionNearEnd}
        contentContainerStyle={styles.content}
        header={<>
        {planner.data?.canOpenPage !== false && pageDetail.error ? <Text style={styles.error}>{pageDetail.error}</Text> : null}
        <FolderWorkspaceDetails
          folderSummary={folderSummary}
          onEditTitle={renameAllowed && !tablet && !editingPhoneTitle
            ? () => setEditingPhoneTitle(true)
            : undefined}
        />
        {!tablet && editingPhoneTitle ? (
          <AppGlassCard testID="task-workspace-title-editor" style={styles.titleEditor}>
            <TextInput
              testID="task-workspace-title-heading"
              value={visibleTitle}
              onChangeText={(value) => {
                titleDraft.current = value;
                setTitle(value);
              }}
              style={styles.title}
              accessibilityLabel={translate('app-planner:folder.title')}
            />
            <View style={styles.titleActions}>
              <TouchableOpacity
                testID="task-workspace-title-cancel-action"
                style={styles.metadataAction}
                disabled={saving}
                onPress={cancelPhoneTitleEdit}
              >
                <Text style={styles.secondaryAction}>{translate('folders:common.cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="task-workspace-title-save-action"
                style={styles.metadataAction}
                disabled={saving}
                onPress={() => { void savePhoneTitle(); }}
              >
                <Text style={styles.link}>{translate(saving ? 'folders:common.saving' : 'folders:common.save')}</Text>
              </TouchableOpacity>
            </View>
          </AppGlassCard>
        ) : null}
        {(planner.data || pageDetail.data) && planner.data?.canOpenPage !== false ? <><View style={styles.sectionGroup}>
          <PlannerSectionHeader title={translate('folders:settings.description')} testID="planner-section-header-description" />
          {planner.data?.canEditPage === false ? <Text style={styles.description}>{plannerDescriptionText(planner.data.blocks)}</Text> : tablet ? (
            <TabletMarkdownEditor ready={persistentDescription.ready}
              testID="task-description"
              ownerKey={draftOwnerKey}
              value={visibleServerDescription}
              draft={visibleDescription}
              onChangeDraft={(value) => {
                descriptionDraft.current = value;
                setDescription(value);
                persistentDescription.setValue(value);
              }}
              onCancel={() => {
                descriptionDraft.current = descriptionServer.current;
                setDescription(descriptionServer.current);
                persistentDescription.clear();
              }}
              onSave={saveTabletDescription}
              emptyText={translate('app-planner:folder.noDescription')}
            />
          ) : (
            <>
              <PlannerForegroundCard testID="task-workspace-description-panel"
                glassTestID="folder-description-glass" foregroundTestID="folder-description-foreground">
                <TextInput
                  editable={persistentDescription.ready}
                  testID="folder-description-input"
                  value={visibleDescription}
                  onChangeText={(value) => {
                    descriptionDraft.current = value;
                    setDescription(value);
                    persistentDescription.setValue(value);
                  }}
                  multiline
                  placeholder={translate('folders:description.label')}
                  placeholderTextColor={t.colors.textPlaceholder}
                  style={styles.description}
                />
              </PlannerForegroundCard>
              <TouchableOpacity testID="task-workspace-save-action" style={styles.action} onPress={save} disabled={saving || !persistentDescription.ready}>
                <Text style={styles.primaryAction}>{translate(saving ? 'folders:common.saving' : 'app-planner:folder.saveChanges')}</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
        <FolderContextSection api={api} folderId={folderSummary.folderId} folderPageId={folderSummary.page.id}
          folders={folders} active={active} onOpenSettings={planner.data?.canEditPage === false ? undefined : () => setSettingsOpen(true)} /></> : null}
        <FolderCards ref={folderCardsRef} api={api} folderId={folderSummary.folderId} active={active} onOpenSession={onOpenSession} cardDisplay={folderCardDisplay} virtualHost/>
        </>}
        footer={<>
        {folder ? (
          <FolderWorkspaceSections
            api={api}
            folder={folder}
            detail={planner.data}
            loading={planner.loading}
            error={planner.error}
            active={active}
            loadMoreSubfolders={planner.loadMoreSubfolders}
            onOpenFolder={onOpenFolder}
            parentFolder={parentFolder}
            newFolderDraft={newFolderDraft}
            onNewFolderDraftChange={setNewFolderDraft}
          />
        ) : null}
        <FolderBoardContent api={api} folderId={folderSummary.folderId} active={active} />
        <View style={styles.sectionGroup}>
          <PlannerSectionHeader title={translate('folders:sections.sessions')} testID="planner-section-header-sessions"
            actionLabel={translate('folders:session.new')} onAction={() => setSuccessionId(null)} />
          <FolderSessionHistory
            api={api}
            folderId={folderSummary.folderId}
            active={active}
            nearEndRef={sessionNearEndRef}
            sessionSummaries={folderSummary.sessions}
            onOpenSession={onOpenSession}
            onLongPressSession={(sessionId) => menus.openSessionMenu({
              sessionId,
              currentFolder: folderSummary,
            })}
          />
        </View>
        </>}/>
      <NewFolderSheet
        visible={settingsOpen}
        api={api}
        folders={folders}
        target={{ kind: 'edit', folder: folderSummary }}
        renameAllowed={renameAllowed}
        onClose={() => setSettingsOpen(false)}
        onSave={settingsActions.saveFolderSettings}
      />
      <SessionSuccessionHost
        api={api}
        request={ownsDraft && successionId !== undefined
          ? { folder: folderSummary, predecessorSessionId: successionId }
          : null}
        onClose={() => setSuccessionId(undefined)}
        onCreated={(sessionId) => onOpenSession?.(sessionId)}
      />
      <SessionSuccessionHost
        api={api}
        request={menus.sessionSuccession}
        onClose={menus.closeSessionSuccession}
        onCreated={(sessionId) => onOpenSession?.(sessionId)}
      />
    </AppKeyboardAvoidingView>
  );
}
