import { captureAuthScope, isAuthScopeCurrent } from '../../lib/auth-scope';
import { usePersistentDraft } from '../../hooks/usePersistentDraft';
import { SelectedModelPresetName } from '../sheets/SelectedModelPresetName';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Platform,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import type { ApiClient } from '../../api/client';
import { AppKeyboardAvoidingView } from '../AppKeyboardAvoidingView';
import type { PlannerFolder } from '../../api/plannerTypes';
import { useChatAttachments } from '../../hooks/useChatAttachments';
import { pendingId } from '../../hooks/plannerActionModels';
import { usePlannerActions } from '../../hooks/usePlannerActions';
import { useNewSessionSelection } from '../sheets/useNewSessionSelection';
import {
  buildAgentActionSheet,
  buildModelPresetActionSheet,
  buildNodeActionSheet,
  resolveAgentActionSheetSelection,
  resolveModelPresetActionSheetSelection,
  resolveNodeActionSheetSelection,
} from '../sheets/newSessionSelection';
import type { PlannerDefaultAssignment } from '../../lib/planner-context-presentation';
import { buildSessionInitiationPrompt } from '../../lib/session-initiation-prompt';
import { getSessionDisplayName } from '../../lib/session-display-name';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { AppModalSurface } from '../AppModalSurface';
import { AttachmentChips } from '../chat/AttachmentChips';
import { AttachmentPickerButton } from '../chat/AttachmentPickerButton';
import { makeStyles as makeChatStyles } from '../chat/ChatBody.styles';
import { SessionSuccessionErrorBoundary } from './SessionSuccessionErrorBoundary';
import { SessionSuccessionDiagnosticFallback } from './SessionSuccessionDiagnosticFallback';
import { SheetErrorNotice, sheetErrorDetail } from './SheetErrorNotice';
import { GroupedGlassSheet } from './GroupedGlassSheet';
import { SessionSelectionRow as SelectionRow } from './SessionSelectionRow';
import { GrowingMultilineInput } from './GrowingMultilineInput';
import {
  buildAtomContextItem,
  buildPlannerFolderContextItem,
  type SessionContextItem,
} from '../../lib/planner-session-context';
import { AddRow, HeadingRow, ReferenceRow } from './FolderContextParts';
import { SuccessionSwitchRow, describeFolderContext } from './SuccessionContextRows';
import { sheetLayerStyles } from './sheetLayers';
import { PlannerAtomContextPicker, type PickedAtomReference } from './PlannerAtomContextPicker';
import { useFolderContextChain, usePageSessionDefaults } from './useFolderContext';
import { makeStyles } from './SessionSuccessionSheet.styles';
import {
  buildEffortActionSheet,
  effortRowValue,
  resolveEffortActionSheetSelection,
} from '../sheets/reasoningEffort';
import {
  isEffortSupported,
  presetSupportsEffort,
  reasoningEffortForSubmit,
} from '../../../../packages/soul-ui/src/lib/reasoning-effort';

export const INITIAL_SESSION_PROMPT = '';

export interface SessionSuccessionSheetProps {
  api: ApiClient | null;
  folder: PlannerFolder;
  predecessorSessionId?: string | null;
  visible: boolean;
  onClose(): void;
  onCreated(sessionId: string): void;
}

export function SessionSuccessionSheet(props: SessionSuccessionSheetProps) {
  const { folder, visible } = props;
  return (
    <SessionSuccessionErrorBoundary
      resetKey={`${folder.page.id}:${visible ? 'open' : 'closed'}`}
      failureContext={{
        folderId: folder.folderId,
        folderPageId: folder.page.id,
        projectPageId: folder.projectPageId,
        visible,
        predecessorSessionId: props.predecessorSessionId ?? null,
        folderBlockCount: folder.blocks.length,
        folderSessionCount: folder.sessions.length,
      }}
      onEmergencyClose={props.onClose}
      renderFallback={(failure) => (
        <SessionSuccessionDiagnosticFallback
          {...props}
          predecessorSessionId={props.predecessorSessionId ?? null}
          failure={failure}
        />
      )}
    >
      <SessionSuccessionSheetContent {...props} />
    </SessionSuccessionErrorBoundary>
  );
}

function SessionSuccessionSheetContent({
  api,
  folder,
  predecessorSessionId,
  visible,
  onClose,
  onCreated,
}: SessionSuccessionSheetProps) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const chatStyles = useMemo(() => makeChatStyles(t), [t]);
  const actions = usePlannerActions(api);
  const settingsNodeId = useSettingsStore((state) => state.nodeId);
  const predecessor = resolveSessionPredecessor(folder, predecessorSessionId);
  const predecessorSession = useSessionStore((state) => (
    predecessor?.agentSessionId ? state.sessions[predecessor.agentSessionId] : undefined
  ));
  const folders = useSessionStore((state) => state.catalog.folders);
  const folderContext = useFolderContextChain(api, folder.folderId, folders, visible);
  const pageDefaults = usePageSessionDefaults(api, folder.page.id, folders, visible);
  const assignmentDefaults = resolveSessionAssignmentDefaults(pageDefaults.data?.defaults ?? null, predecessor);
  const folderContextFailed = Boolean(folderContext.error ?? pageDefaults.error);
  const folderContextDetail = folderContextFailed
    ? translate('folders:context.loadError')
    : describeFolderContext(folderContext.data, Boolean(pageDefaults.data));
  const [references, setReferences] = useState<PickedAtomReference[]>([]);
  const [referencePickerOpen, setReferencePickerOpen] = useState(false);
  const [includeFolderContext, setIncludeFolderContext] = useState(true);
  const [inheritPredecessor, setInheritPredecessor] = useState(Boolean(predecessor));
  const instructionDraft = usePersistentDraft('session-succession', [predecessor?.agentSessionId ?? folder.folderId], INITIAL_SESSION_PROMPT);
  const { value: initialInstruction, setValue: setInitialInstruction } = instructionDraft;
  const [attachmentSessionId, setAttachmentSessionId] = useState(() => pendingId('attachment'));
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const submissionCompleted = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const submissionPending = useRef(false);
  const [executionExpanded, setExecutionExpanded] = useState(
    !assignmentDefaults.nodeId || !assignmentDefaults.agentId,
  );
  // null = follow the selected preset's advertised default.
  const [selectedEffort, setSelectedEffort] = useState<string | null>(
    assignmentDefaults.reasoningEffort,
  );
  const contentScrollRef = useRef<ScrollView | null>(null);
  const wasVisible = useRef(false);
  const openingPredecessor = useRef(predecessor);
  openingPredecessor.current = predecessor;
  const selection = useNewSessionSelection({
    visible,
    api,
    folders: [],
    settingsNodeId,
    defaultNodeId: assignmentDefaults.nodeId,
    defaultAgentId: assignmentDefaults.agentId,
    defaultModelPresetId: assignmentDefaults.modelPreset,
  });
  const {
    attachments,
    uploading,
    attachmentsReady,
    pickAttachment,
    removeAttachment,
    clearAttachments,
  } = useChatAttachments({
    api,
    sessionId: attachmentSessionId,
    nodeId: selection.effectiveNodeId ?? undefined,
    folderId: folder.folderId,
    disabled: !visible || submitting || !selection.effectiveNodeId,
    reuploadOnNodeChange: true,
  });

  useEffect(() => {
    const opening = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (!opening) return;
    submissionCompleted.current = false;
    setSubmissionError(null);
    setIncludeFolderContext(true);
    setReferences([]);
    setReferencePickerOpen(false);
    setInheritPredecessor(Boolean(openingPredecessor.current));
    setAttachmentSessionId(pendingId('attachment'));
    clearAttachments();
  }, [clearAttachments, visible]);

  useEffect(() => {
    clearAttachments();
  }, [api, clearAttachments]);

  const contextSelection = buildSuccessionContextSelection({
    folder,
    includeFolderContext,
    references,
  });

  const pickNode = () => {
    if (submissionPending.current) return;
    const sheet = buildNodeActionSheet(selection.nodes);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      if (submissionPending.current) return;
      const result = resolveNodeActionSheetSelection(
        index,
        selection.nodes,
        sheet.cancelButtonIndex,
      );
      if (!result.cancelled) selection.setSelectedNodeId(result.nodeId);
    });
  };

  const pickAgent = () => {
    if (submissionPending.current) return;
    const sheet = buildAgentActionSheet(selection.agents);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      if (submissionPending.current) return;
      const result = resolveAgentActionSheetSelection(
        index,
        selection.agents,
        sheet.cancelButtonIndex,
      );
      if (!result.cancelled) selection.setAgentId(result.agentId);
    });
  };

  const effortPreset = selection.effectiveModelPreset;
  // node + preset: two nodes can advertise the same preset id with different
  // defaults, and a catalogue refresh for the same pair is not a switch.
  // A carried-over value this preset cannot run must be resolved deliberately —
  // either a different level or an explicit "기본값 사용" — never dropped at
  // submit: the row would keep showing a level the session never uses. While the
  // catalogue is still loading `effortPreset` is null and nothing is claimed.
  const effortUnsupported = !isEffortSupported(effortPreset, selectedEffort);
  const effortPresetKey = selection.effectiveModelPresetId
    ? `${selection.effectiveNodeId ?? ''}::${selection.effectiveModelPresetId}`
    : null;
  const lastEffortPresetKey = useRef(effortPresetKey);

  // Keyed on the preset *id*, not the loaded preset object, for two reasons:
  //  - changing model or node must adopt the new preset's default even when the
  //    previous pick is also legal there, and even when two nodes advertise the
  //    same preset id with different defaults;
  //  - the id is known synchronously while the catalog request is still in
  //    flight, so an inherited value cannot be wiped before the presets arrive.
  useEffect(() => {
    if (lastEffortPresetKey.current === effortPresetKey) return;
    lastEffortPresetKey.current = effortPresetKey;
    setSelectedEffort(null);
  }, [effortPresetKey]);

  // Reopening for a different predecessor must not keep the previous sheet's
  // pick; the selection hook resets node/agent/model the same way.
  useEffect(() => {
    if (!visible) return;
    lastEffortPresetKey.current = effortPresetKey;
    setSelectedEffort(assignmentDefaults.reasoningEffort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const pickEffort = useCallback(() => {
    if (submissionPending.current) return;
    const sheet = buildEffortActionSheet(effortPreset);
    ActionSheetIOS.showActionSheetWithOptions(
      { options: sheet.options, cancelButtonIndex: sheet.cancelButtonIndex, title: sheet.title },
      (index) => {
        if (submissionPending.current) return;
        const picked = resolveEffortActionSheetSelection(effortPreset, index);
        if (picked === undefined) return;
        setSelectedEffort(picked);
      },
    );
  }, [effortPreset]);

  const pickModel = () => {
    if (submissionPending.current) return;
    const sheet = buildModelPresetActionSheet(selection.modelPresets);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      if (submissionPending.current) return;
      const result = resolveModelPresetActionSheetSelection(
        index,
        selection.modelPresets,
        sheet.cancelButtonIndex,
      );
      if (!result.cancelled) {
        selection.setSelectedModelPresetId(result.modelPresetId);
      }
    });
  };

  const submit = async () => {
    if (
      submissionPending.current
      || submissionCompleted.current
      || !attachmentsReady
      || !instructionDraft.ready
      || !selection.effectiveNodeId
      || !selection.agentId
      || selection.modelPresetSelectionInvalid
      || effortUnsupported
    ) return;
    const scope = captureAuthScope();
    submissionPending.current = true;
    setSubmissionError(null);
    setSubmitting(true);
    try {
      const response = await actions.createFolderSession({
        folder: folder,
        prompt: buildSessionInitiationPrompt(initialInstruction),
        nodeId: selection.effectiveNodeId,
        agentId: selection.agentId,
        ...(selection.selectedModelPresetId
          ? { modelPreset: selection.selectedModelPresetId }
          : {}),
        ...(reasoningEffortForSubmit(effortPreset, selectedEffort)
          ? { reasoningEffort: reasoningEffortForSubmit(effortPreset, selectedEffort)! }
          : {}),
        ...(inheritPredecessor && predecessor?.agentSessionId
          ? { predecessorSessionId: predecessor.agentSessionId }
          : {}),
        needsPageAnchor: contextSelection.needsPageAnchor,
        extraContextItems: contextSelection.contextItems,
        ...(attachments.length > 0
          ? { attachmentPaths: attachments.map((attachment) => attachment.path) }
          : {}),
      });
      if (!isAuthScopeCurrent(scope)) return;
      if (!response.agentSessionId) throw new Error(translate('app-planner:error.sessionIdMissing'));
      submissionCompleted.current = true;
      instructionDraft.clearIfMatches(initialInstruction);
      onCreated(response.agentSessionId);
      closeSheet();
    } catch (error) {
      if (isAuthScopeCurrent(scope)) setSubmissionError(sheetErrorDetail(error));
    } finally {
      submissionPending.current = false;
      setSubmitting(false);
    }
  };

  const closeSheet = () => {
    clearAttachments();
    onClose();
  };
  const requestClose = () => {
    if (!submitting && !submissionPending.current) closeSheet();
  };
  const canSubmit = Boolean(
    instructionDraft.ready && selection.effectiveNodeId
      && selection.agentId
      && !selection.modelPresetSelectionInvalid
      && !effortUnsupported
      && !submitting
      && attachmentsReady,
  );
  const executionNeedsAttention = !selection.effectiveNodeId || !selection.agentId
    || selection.modelPresetSelectionInvalid || (effortUnsupported && effortPreset !== null);
  const showExecution = executionExpanded || executionNeedsAttention;
  useEffect(() => {
    // Keep the resolved choice in view after correcting an invalid selection.
    if (executionNeedsAttention) setExecutionExpanded(true);
  }, [executionNeedsAttention]);
  return (
    <AppModalSurface
      visible={visible}
      variant="expanded"
      modalId="modal_session_succession"
      presentationStyle="pageSheet"
      onRequestClose={requestClose}
      safeAreaTestID="succession-safe-area"
    >
      <View style={[sheetLayerStyles.layer, referencePickerOpen ? sheetLayerStyles.coveredLayer : null]}
        pointerEvents={referencePickerOpen ? 'none' : 'auto'} accessibilityElementsHidden={referencePickerOpen}
        importantForAccessibility={referencePickerOpen ? 'no-hide-descendants' : 'auto'}>
      <View testID="succession-header" style={styles.header}>
            <TouchableOpacity accessibilityLabel={translate('app-planner:succession.cancel')} style={styles.headerButton} onPress={requestClose} disabled={submitting}><Text style={[styles.headerAction, submitting && styles.disabled]}>{translate('folders:common.cancel')}</Text></TouchableOpacity>
            <Text testID="succession-header-title" style={styles.title}>{translate('folders:session.new')}</Text>
            <TouchableOpacity testID="succession-submit" accessibilityLabel={translate('cards:startSession')} style={[styles.headerButton, styles.headerButtonEnd]} onPress={submit} disabled={!canSubmit}>
              {submitting
                ? <ActivityIndicator color={t.colors.accent} />
                : <Text style={[styles.headerAction, !canSubmit && styles.disabled]}>{translate('cards:startSession')}</Text>}
            </TouchableOpacity>
      </View>
      <AppKeyboardAvoidingView testID="succession-keyboard" behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.keyboard}>
        <ScrollView
          ref={contentScrollRef}
          testID="succession-content"
          contentContainerStyle={styles.content}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        >
          <View style={styles.section} testID="succession-folder-scope">
            <Text style={styles.meta}>{translate('sessions:targetFolder')}</Text>
            <Text style={styles.folderTitle}>{folder.page.title}</Text>
            {submissionError ? <SheetErrorNotice summary={translate('app-planner:succession.startFailed')} detail={submissionError} /> : null}
          </View>

          <View style={styles.section} testID="succession-request-section">
            <HeadingRow title={translate('sessions:startPrompt')} />
            <GroupedGlassSheet testID="succession-initial-instruction-group">
              <View style={styles.formField}>
                <AttachmentChips
                  attachments={attachments}
                  styles={chatStyles}
                  textSecondaryColor={t.colors.textSecondary}
                  textMutedColor={t.colors.textMuted}
                  onRemove={removeAttachment}
                  disabled={submitting}
                />
                <View style={styles.initialComposerRow}>
                  <AttachmentPickerButton
                    testID="succession-attachment-button"
                    surfaceTestID="succession-attachment-visual"
                    uploading={uploading}
                    disabled={submitting || !selection.effectiveNodeId}
                    onPress={pickAttachment}
                  />
                  <GrowingMultilineInput editable={instructionDraft.ready && !submitting}
                    testID="succession-initial-instruction"
                    value={initialInstruction}
                    onChangeText={setInitialInstruction}
                    outerScrollRef={contentScrollRef}
                    minHeight={t.foundation.minHeight.memo}
                    maxHeight={t.foundation.minHeight.memo * 2}
                    verticalPadding={t.spacing.sm}
                    placeholder={translate('sessions:initialInstructionPlaceholder')}
                    placeholderTextColor={t.colors.textPlaceholder}
                    style={[styles.initialInput, styles.initialComposerInput]}
                  />
                </View>
              </View>
            </GroupedGlassSheet>
          </View>

          <View style={styles.section} testID="succession-execution-section">
          <HeadingRow title={translate('sessions:environment')} />
          <GroupedGlassSheet testID="succession-selection-group">
            <TouchableOpacity testID="succession-execution-disclosure" style={styles.disclosure}
              accessibilityRole="button" accessibilityLabel={translate('sessions:environment')}
              accessibilityState={{ expanded: showExecution }} disabled={submitting || executionNeedsAttention}
              onPress={() => setExecutionExpanded(current => !current)}>
              <View style={styles.disclosureBody}>
                <Text testID="succession-execution-summary" style={styles.rowTitle} numberOfLines={1}>
                  {selection.selectedAgentName} · {selection.selectedNodeName} · <SelectedModelPresetName selection={selection} />
                  {presetSupportsEffort(effortPreset) ? ` · ${effortRowValue(effortPreset, selectedEffort)}` : ''}
                </Text>
              </View>
              <Text style={styles.disclosureAction}>{executionNeedsAttention ? translate('ui:attention.required') : showExecution ? `${translate('cards:collapse')} ⌃` : translate('app-planner:succession.change')}</Text>
            </TouchableOpacity>
            {showExecution ? <View testID="succession-execution-details" style={styles.disclosureDetails}>
            {!selection.effectiveNodeId || !selection.agentId ? <Text style={styles.selectionError}>{translate('app-planner:succession.chooseNodeAndAgent')}</Text> : null}
            <SelectionRow disabled={submitting} testID="succession-selection-node" label={translate('folders:settings.node')} value={selection.selectedNodeName} onPress={pickNode} styles={styles} />
            <SelectionRow disabled={submitting} testID="succession-selection-agent" label={translate('cards:agent')} value={selection.selectedAgentName} onPress={pickAgent} styles={styles} />
            <SelectionRow disabled={submitting} testID="succession-selection-model" label={translate('cards:model')} value={<SelectedModelPresetName selection={selection} />} valueLines={2} onPress={pickModel} styles={styles} />
            {presetSupportsEffort(effortPreset) ? (
              <SelectionRow
                testID="succession-selection-effort"
                disabled={submitting}
                label={translate('sessions:reasoningEffort')}
                value={effortRowValue(effortPreset, selectedEffort)}
                onPress={pickEffort}
                styles={styles}
              />
            ) : null}
            {effortUnsupported && effortPreset !== null ? (
              <>
                <Text style={styles.selectionError} accessibilityRole="alert">
                  {translate(presetSupportsEffort(effortPreset)
                    ? 'app-planner:succession.effortUnsupported'
                    : 'app-planner:succession.effortUnlisted')}
                </Text>
                <SelectionRow
                  testID="succession-effort-use-default"
                  disabled={submitting}
                  label={translate('app-planner:succession.inheritedEffort')}
                  value={translate('sessions:useDefault')}
                  onPress={() => { if (!submissionPending.current) setSelectedEffort(null); }}
                  styles={styles}
                />
              </>
            ) : null}
            {selection.selectedModelPresetUsageWarning ? (
              <Text style={styles.warningBadge}>{translate('accounts:quota.delayed')}</Text>
            ) : null}
            {selection.modelPresetSelectionInvalid ? (
              <Text style={styles.selectionError} accessibilityRole="alert">
                {translate('accounts:models.unavailable')}
              </Text>
            ) : null}
            </View> : null}
          </GroupedGlassSheet>
          </View>

          <View style={styles.section} testID="succession-context-section">
          <HeadingRow title={translate('sessions:sharedMaterials')} />
          <GroupedGlassSheet testID="succession-context-group">
            {[
              <SuccessionSwitchRow
                key="folder"
                disabled={submitting}
                value={includeFolderContext}
                testID="succession-check-task-context"
                label={translate('sessions:folderContext')}
                detail={folderContextDetail}
                onRetry={folderContextFailed ? () => { folderContext.retry(); pageDefaults.retry(); } : undefined}
                onChange={(value) => { if (!submissionPending.current) setIncludeFolderContext(value); }}
                styles={styles}
              />,
              <SuccessionSwitchRow
                key="predecessor"
                testID="succession-check-predecessor"
                disabled={submitting || !predecessor}
                value={Boolean(predecessor) && inheritPredecessor}
                label={translate('sessions:previousSession')}
                detail={predecessor ? getSessionDisplayName(predecessorSession, predecessor.agentSessionId) : translate('sessions:noPreviousSession')}
                onChange={(value) => { if (!submissionPending.current) setInheritPredecessor(value); }}
                styles={styles}
              />,
              ...references.map((reference) => (
                <ReferenceRow key={`${reference.instance}:${reference.nodeId}`} testID={`succession-reference-${reference.nodeId}`}
                  item={reference} disabled={submitting}
                  onRemove={() => setReferences((current) => current.filter((item) => item !== reference))} />
              )),
              <AddRow key="add" testID="succession-reference-add" label={translate('folders:settings.addReference')} disabled={submitting}
                onPress={() => setReferencePickerOpen(true)} />,
            ]}
          </GroupedGlassSheet>
          </View>

        </ScrollView>
      </AppKeyboardAvoidingView>
      </View>
      {referencePickerOpen ? (
        <View style={sheetLayerStyles.pickerLayer}>
          <PlannerAtomContextPicker visible api={api} onClose={() => setReferencePickerOpen(false)}
            onPicked={(picked) => setReferences((current) => [
              ...current.filter((item) => item.instance !== picked.instance || item.nodeId !== picked.nodeId),
              picked,
            ])} />
        </View>
      ) : null}
    </AppModalSurface>
  );
}

export function buildSuccessionContextSelection({
  folder,
  includeFolderContext,
  references = [],
}: {
  folder: PlannerFolder;
  includeFolderContext: boolean;
  references?: readonly PickedAtomReference[];
}): { needsPageAnchor: boolean; contextItems: SessionContextItem[] } {
  const contextItems: SessionContextItem[] = [];
  if (includeFolderContext) {
    contextItems.push(buildPlannerFolderContextItem(folder));
  }
  const atomItem = buildAtomContextItem(references);
  if (atomItem) contextItems.push(atomItem);
  return { needsPageAnchor: includeFolderContext, contextItems };
}

export function resolveSessionPredecessor(
  folder: PlannerFolder,
  predecessorSessionId: string | null | undefined,
) {
  if (typeof predecessorSessionId !== 'string') return undefined;
  return folder.sessions.find((session) => session.agentSessionId === predecessorSessionId);
}

export function resolveSessionAssignmentDefaults(
  assignment: Pick<PlannerDefaultAssignment, 'agentId' | 'nodeId' | 'modelPreset'> | null,
  predecessor: {
    agentId?: string | null;
    nodeId?: string | null;
    modelPreset?: string | null;
    reasoningEffort?: string | null;
  } | undefined,
): {
  agentId: string | null;
  nodeId: string | null;
  modelPreset: string | null;
  reasoningEffort: string | null;
} {
  return {
    agentId: assignment?.agentId ?? predecessor?.agentId ?? null,
    nodeId: assignment?.nodeId ?? predecessor?.nodeId ?? null,
    modelPreset: assignment?.modelPreset ?? predecessor?.modelPreset ?? null,
    // Page defaults carry no effort, so it is inherited from the predecessor
    // session alone. Dropping it would rerun the successor at the preset default.
    reasoningEffort: predecessor?.reasoningEffort ?? null,
  };
}
