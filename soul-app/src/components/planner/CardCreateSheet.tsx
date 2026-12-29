import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { AppKeyboardAvoidingView } from '../AppKeyboardAvoidingView';
import * as Crypto from 'expo-crypto';
import { ApiHttpError } from '../../api/clientCore';
import type { ApiClient } from '../../api/client';
import type { CardAssignment, CardDto } from '../../api/cardTypes';
import { cardOperationId, useCardActions } from '../../hooks/useCardActions';
import { useChatAttachments } from '../../hooks/useChatAttachments';
import { usePersistentDraft } from '../../hooks/usePersistentDraft';
import { useSessionStore } from '../../store/sessionStore';
import { removeCard, useCardStore } from '../../store/cardStore';
import { useShallow } from 'zustand/react/shallow';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { AppModalSurface } from '../AppModalSurface';
import { AttachmentChips } from '../chat/AttachmentChips';
import { AttachmentPickerButton } from '../chat/AttachmentPickerButton';
import { makeStyles as makeChatStyles } from '../chat/ChatBody.styles';
import { GrowingMultilineInput } from './GrowingMultilineInput';
import { useNewSessionSelection } from '../sheets/useNewSessionSelection';
import { cardFiles } from '../../lib/card-files';
import { SheetErrorNotice, sheetErrorDetail } from './SheetErrorNotice';
import { CardRequestView } from './CardRequestView';
import { ExecutionSelectionSheet } from './ExecutionSelectionSheet';
import { FolderSelectionSheet } from './FolderSelectionSheet';
import { GroupedGlassSheet } from './GroupedGlassSheet';
import { SessionSelectionRow } from './SessionSelectionRow';
import { SelectedModelPresetName } from '../sheets/SelectedModelPresetName';
import { makeStyles } from './SessionSuccessionSheet.styles';
import { AttachmentReadContextProvider } from '../../navigation/ContentLinkContexts';
import { SuccessionSwitchRow } from './SuccessionContextRows';
import type { CardCloseWhen } from '../../../../packages/wire-schema/src/card_item_check';

function pendingCard(id: string, payload: Parameters<ApiClient['createCard']>[0]): CardDto {
  const now = new Date().toISOString();
  const agentId = (payload.assignee?.kind === 'agent' ? payload.assignee.agentId : null) ?? null;
  return { id, folderId: payload.folderId, title: payload.title, request: payload.request, brief: '', status: 'todo',
    positionKey: '', queuePositionKey: null, blockedKind: null, blockedDetail: null,
    assigneeKind: agentId ? 'agent' : null, assigneeAgentId: agentId, assigneeSessionId: null, assigneeUserId: null,
    nodeId: payload.nodeId ?? null, modelPreset: payload.modelPreset ?? null, archived: false, version: 0,
    createdAt: now, updatedAt: now };
}

export function CardCreateSheet({ api, onClose, folderId: initialFolderId }: { api: ApiClient | null; onClose(): void; folderId?: string }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const chat = useMemo(() => makeChatStyles(t), [t]);
  const settings = useSettingsStore(useShallow((state) => ({
    serverUrl: state.serverUrl,
    setCardAssignment: state.setCardAssignment,
  })));
  const remembered = useSettingsStore((state) => state.cardAssignments[state.serverUrl]);
  const folders = useSessionStore((state) => state.catalog.folders);
  const [folderId, setFolderId] = useState(initialFolderId ?? remembered?.folderId ?? '');
  const [execution, setExecution] = useState<CardAssignment>(() => ({ folderId: initialFolderId ?? remembered?.folderId ?? '',
    nodeId: remembered?.nodeId ?? null, agentId: remembered?.agentId ?? null, modelPreset: remembered?.modelPreset ?? null }));
  const selection = useNewSessionSelection({ visible: true, api, folders, settingsNodeId: null,
    defaultNodeId: execution.nodeId, defaultAgentId: execution.agentId,
    // Mirror the confirmed picker defaults; the picker owns node transitions.
    defaultModelPresetId: execution.modelPreset });
  const assignment = { folderId, nodeId: selection.effectiveNodeId ?? null, agentId: selection.agentId, modelPreset: selection.effectiveModelPresetId };
  const [title, setTitle] = useState('');
  const [closeWhen, setCloseWhen] = useState<CardCloseWhen>('review');
  const draft = usePersistentDraft('card-request', [initialFolderId ?? 'all'], '');
  const { value: request, setValue: setRequest } = draft;
  const [selecting, setSelecting] = useState<'folder' | 'execution' | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const { run, pending } = useCardActions(api, cause => setErrorDetail(sheetErrorDetail(cause)));
  const saving = useRef(false);
  const completed = useRef(false);
  const submission = useRef<{ payload: Parameters<ApiClient['createCard']>[0]; assignment: CardAssignment; rejected?: boolean } | null>(null);
  const [retryingSnapshot, setRetryingSnapshot] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const locked = pending || retryingSnapshot;
  const [uploadId] = useState(() => Crypto.randomUUID());
  const files = useChatAttachments({ api, sessionId: uploadId, nodeId: selection.effectiveNodeId ?? undefined,
    folderId, disabled: locked, reuploadOnNodeChange: true });
  const scroll = useRef<ScrollView>(null);
  const canSave = !!api && draft.ready && !pending && files.attachmentsReady && !!folderId
    && !!title.trim() && (!files.attachments.length || !!selection.effectiveNodeId);
  const save = async () => {
    if (!api || !canSave || saving.current || completed.current) return;
    saving.current = true;
    setErrorDetail(null);
    const candidate = { folderId, title: title.trim(), request, queue: false,
      nodeId: assignment.nodeId, assignee: assignment.agentId ? { kind: 'agent' as const, agentId: assignment.agentId } : null, modelPreset: assignment.modelPreset,
      attachments: cardFiles(files.attachments), ...(closeWhen === 'machine' ? { closeWhen } : {}) };
    const previous = submission.current;
    const { idempotencyKey: _key, ...previousPayload } = previous?.payload ?? {};
    const reuse = previous && (!previous.rejected || JSON.stringify(previousPayload) === JSON.stringify(candidate));
    const attempt = reuse ? previous : { assignment, payload: { ...candidate, idempotencyKey: cardOperationId() }, rejected: false };
    submission.current = attempt;
    const temporaryId = `pending-card-${attempt.payload.idempotencyKey}`;
    try {
      if (await run(async () => {
        try {
          const result = await api.createCard(attempt.payload);
          removeCard(temporaryId);
          return result;
        }
        catch (cause) {
          removeCard(temporaryId);
          setSubmitted(false);
          attempt.rejected = cause instanceof ApiHttpError && [400, 403, 404, 422].includes(cause.status);
          setRetryingSnapshot(!attempt.rejected);
          throw cause;
        }
      }, () => {
        setSubmitted(true);
        useCardStore.getState().putCard(pendingCard(temporaryId, attempt.payload));
      })) {
        completed.current = true;
        settings.setCardAssignment(settings.serverUrl, attempt.assignment);
        draft.clearIfMatches(attempt.payload.request ?? ''); files.clearAttachments(); onClose();
      }
    } finally {
      saving.current = false;
    }
  };
  const requestClose = () => { if (!pending && !saving.current) onClose(); };
  return <>
    <AppModalSurface visible={!selecting && !submitted} modalId="modal_card_assignment" variant="expanded" presentationStyle="pageSheet" onRequestClose={requestClose}>
      <View testID="card-create-header" style={styles.header}>
        <TouchableOpacity accessibilityLabel={translate('app-cards:create.cancel')} style={styles.headerButton} onPress={requestClose} disabled={pending}><Text style={[styles.headerAction, pending && styles.disabled]}>{translate('cards:cancel')}</Text></TouchableOpacity>
        <Text style={styles.title}>{translate('cards:newCard')}</Text>
        <TouchableOpacity accessibilityLabel={translate('cards:saveCard')} style={styles.headerButton} disabled={!canSave} onPress={() => { void save(); }}>
          {pending ? <ActivityIndicator color={t.colors.accent} /> : <Text style={[styles.headerAction, !canSave && styles.disabled]}>{translate('cards:saveDraft')}</Text>}
        </TouchableOpacity>
      </View>
      <AppKeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.keyboard}>
        <ScrollView ref={scroll} testID="card-create-content" contentContainerStyle={styles.content}
          keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
          {errorDetail ? <SheetErrorNotice summary={translate('app-cards:create.saveFailed')} detail={errorDetail} /> : null}
          {retryingSnapshot ? <Text style={styles.purpose}>{translate('app-cards:create.saveUnconfirmed')}</Text> : null}
          <Text style={styles.purpose}>{translate('cards:saveDraftHint')}</Text>
          <GroupedGlassSheet>
            <SessionSelectionRow label={translate('app-cards:create.folder')} value={folders.find((folder) => folder.id === folderId)?.name ?? translate('cards:selectFolder')}
              accessibilityLabel={translate('app-cards:create.chooseFolder')} styles={styles} disabled={locked || files.uploading} onPress={() => setSelecting('folder')} />
          </GroupedGlassSheet>
          <View style={styles.section} testID="card-create-title-section">
            <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>{translate('cards:title')}</Text><Text style={styles.required}>{translate('app-cards:create.required')}</Text></View>
            <GroupedGlassSheet><View style={styles.formField}>
              <TextInput accessibilityLabel={translate('cards:title')} placeholder={translate('app-cards:create.titlePlaceholder')} value={title} onChangeText={setTitle}
                style={[styles.initialInput, { textAlignVertical: 'center' }]}
                placeholderTextColor={t.colors.textPlaceholder} editable={!locked} />
          </View></GroupedGlassSheet>
          </View>
          <View style={styles.section} testID="card-create-request-section">
            <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>{translate('app-cards:create.request')}</Text><Text style={styles.required}>{translate('cards:optional')}</Text></View>
            <GroupedGlassSheet><View style={styles.formField}>
              <AttachmentChips attachments={files.attachments} onRemove={files.removeAttachment} disabled={locked}
                styles={chat} textSecondaryColor={t.colors.textSecondary} textMutedColor={t.colors.textMuted} />
              <GrowingMultilineInput accessibilityLabel={translate('cards:rawRequest')} placeholder={translate('cards:rawRequest')} value={request} onChangeText={setRequest}
                style={styles.initialInput} outerScrollRef={scroll} minHeight={t.foundation.minHeight.memo}
                maxHeight={t.foundation.minHeight.memo * 2} verticalPadding={t.spacing.sm}
                placeholderTextColor={t.colors.textPlaceholder} editable={!locked && draft.ready} />
              <AttachmentReadContextProvider context={{ type: 'owner' }}>
                <CardRequestView request="" attachments={cardFiles(files.attachments.filter((file) => !!file.path))} />
              </AttachmentReadContextProvider>
              {files.error && files.attachments.length ? <SheetErrorNotice summary={translate('app-cards:create.uploadFailed')} detail={files.error} /> : null}
              <AttachmentPickerButton uploading={files.uploading} disabled={locked || !selection.effectiveNodeId} onPress={files.pickAttachment} />
              {!selection.effectiveNodeId ? <Text style={styles.meta}>{translate('app-cards:create.selectNodeToAttach')}</Text> : null}
          </View></GroupedGlassSheet>
          </View>
          <GroupedGlassSheet testID="card-create-execution-group">
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={translate('app-cards:target.choose')}
              accessibilityHint={translate('app-cards:target.hint')} style={styles.disclosure}
              disabled={locked || files.uploading} onPress={() => setSelecting('execution')}>
              <View style={styles.disclosureBody}>
                <Text style={styles.rowTitle}>{translate('app-cards:create.targetOptional')}</Text>
                <Text style={styles.meta}>{selection.selectedAgentName}, {selection.selectedNodeName}</Text>
                <Text style={styles.meta}><SelectedModelPresetName selection={selection} /></Text>
              </View>
              <Text style={styles.disclosureAction}>{translate('app-cards:create.change')}</Text>
            </TouchableOpacity>
            {!selection.effectiveNodeId || !selection.agentId ? <Text style={[styles.selectionError, styles.meta]}>{translate('app-cards:create.targetLater')}</Text> : null}
            {selection.modelPresetSelectionInvalid ? <Text style={styles.selectionError} accessibilityRole="alert">{translate('accounts:models.unavailable')}</Text> : null}
          </GroupedGlassSheet>
          <GroupedGlassSheet testID="card-create-close-when-group">
            <SuccessionSwitchRow testID="card-create-close-when" value={closeWhen === 'machine'} label={translate('cards:closeWhen.label')}
              detail={closeWhen === 'machine' ? translate('cards:closeWhen.hint') : undefined} disabled={locked}
              onChange={value => setCloseWhen(value ? 'machine' : 'review')} styles={styles} />
          </GroupedGlassSheet>
        </ScrollView>
      </AppKeyboardAvoidingView>
    </AppModalSurface>
    {selecting === 'folder' ? <FolderSelectionSheet api={api} onClose={() => setSelecting(null)} onSelect={setFolderId} /> : null}
    {selecting === 'execution' ? <ExecutionSelectionSheet api={api} value={assignment} onClose={() => setSelecting(null)} onSave={(next) => {
      setExecution(next);
    }} /> : null}
  </>;
}
