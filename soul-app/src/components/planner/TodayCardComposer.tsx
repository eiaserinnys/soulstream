import { usePersistentDraft } from '../../hooks/usePersistentDraft';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Crypto from 'expo-crypto';
import type { ApiClient } from '../../api/client';
import type { CardAssignment } from '../../api/cardTypes';
import { useShallow } from 'zustand/react/shallow';
import { useSettingsStore } from '../../store/settingsStore';
import { useSessionStore } from '../../store/sessionStore';
import { toSession } from '../../api/mappers';
import { useChatStore } from '../../store/chatStore';
import { captureAuthScope } from '../../lib/auth-scope';
import { useUIStore } from '../../store/uiStore';
import { buildNewSessionCreatePayload, commitNewSessionCreation } from '../sheets/newSessionSubmit';
import { useChatAttachments } from '../../hooks/useChatAttachments';

import { useTokens } from '../../theme';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { GlassButton } from '../GlassSurface';
import { ChatComposer } from '../chat/ChatComposer';
import { AttachmentChips } from '../chat/AttachmentChips';
import { makeStyles as chatStyles } from '../chat/ChatBody.styles';
import { useNewSessionSelection } from '../sheets/useNewSessionSelection';
import { SelectedModelPresetName } from '../sheets/SelectedModelPresetName';
import { PlannerForegroundCard } from './PlannerForegroundCard';
import { FolderSelectionSheet } from './FolderSelectionSheet';
import { ExecutionSelectionSheet } from './ExecutionSelectionSheet';
import { todayCardStyles } from './TodayCard.styles';

export function TodayCardComposer({ api, onCreated, autoFocus = false, onCollapse }: { api: ApiClient | null; onCreated?(sessionId: string): void; autoFocus?: boolean; onCollapse?(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const inputRef = useRef<TextInput | null>(null);
  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  const styles = useMemo(() => todayCardStyles(t), [t]);
  const chat = useMemo(() => chatStyles(t), [t]);
  const settings = useSettingsStore(useShallow((state) => ({
    serverUrl: state.serverUrl,
    nodeId: state.nodeId,
    setCardAssignment: state.setCardAssignment,
  })));
  const folders = useSessionStore((state) => state.catalog.folders);
  const remembered = useSettingsStore((state) => state.cardAssignments[state.serverUrl]);
  const [assignment, setAssignment] = useState<CardAssignment | null>(null);
  const value = assignment ?? remembered ?? { folderId: '', nodeId: settings.nodeId, agentId: null, modelPreset: null };
  const draft = usePersistentDraft('main-composer', [], '');
  const { value: text, setValue: setText } = draft;
  const [selecting, setSelecting] = useState<'folder' | 'execution' | null>(null);
  // The new-session dialog uses the same upload route with a draft UUID before a session exists.
  const [uploadId, setUploadId] = useState(() => Crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const submitting = React.useRef(false);
  const attachments = useChatAttachments({ api, sessionId: uploadId, nodeId: value.nodeId ?? settings.nodeId ?? undefined,
    folderId: value.folderId, disabled: pending, reuploadOnNodeChange: true });
  const labels = useNewSessionSelection({ visible: true, api, folders, settingsNodeId: settings.nodeId,
    defaultFolderId: value.folderId, defaultNodeId: value.nodeId ?? settings.nodeId,
    defaultAgentId: value.agentId, defaultModelPresetId: value.modelPreset, preserveAgentOnNodeChange: true });
  const disabled = pending || attachments.uploading || !draft.ready;
  const canSend = !!api && !!text.trim() && !!value.folderId && !!value.agentId
    && !labels.modelPresetSelectionInvalid && attachments.attachmentsReady && !disabled;
  const submit = async () => {
    if (!api || !canSend) return;
    if (submitting.current) return;
    const submitted = text;
    const submittedAttachments = attachments.attachments;
    submitting.current = true; setPending(true);
    draft.clear();
    attachments.clearAttachments();
    const scope = captureAuthScope().generation;
    const temporaryId = `pending-session-${Crypto.randomUUID()}`;
    useSessionStore.getState().upsertSession(toSession({ agentSessionId: temporaryId, displayName: null, status: 'pending',
      prompt: submitted, folderId: value.folderId, nodeId: value.nodeId ?? settings.nodeId, agentId: value.agentId }), { feedEvent: true });
    useSessionStore.getState().assignSessionToCatalog(temporaryId, value.folderId, null);
    try {
      const { payload, submitNodeId } = buildNewSessionCreatePayload({ text: submitted, selectedFolderId: value.folderId,
        agentId: value.agentId, selectedNodeId: value.nodeId, settingsNodeId: settings.nodeId, attachments: submittedAttachments });
      const response = await api.createSession({ ...payload, modelPreset: value.modelPreset ?? labels.effectiveModelPresetId ?? undefined });
      if (captureAuthScope().generation !== scope) return;
      useSessionStore.getState().deleteSession(temporaryId);
      commitNewSessionCreation({ response, text: submitted, selectedFolderId: value.folderId, submitNodeId, agentId: value.agentId,
        agents: labels.agents, upsertSession: useSessionStore.getState().upsertSession,
        assignSessionToCatalog: useSessionStore.getState().assignSessionToCatalog,
        setPendingFirstMessage: useChatStore.getState().setPendingFirstMessage,
        onCreated: (id) => { if (onCreated) onCreated(id); else useUIStore.getState().openSessionAtEvent(id); },
        clearAttachments: attachments.clearAttachments, onClose: () => undefined });
      settings.setCardAssignment(settings.serverUrl, value);
      setUploadId(Crypto.randomUUID());
    } catch (cause) {
      useSessionStore.getState().deleteSession(temporaryId);
      setText(current => current && current !== submitted ? `${submitted}\n\n${current}` : submitted);
      attachments.restoreAttachments(submittedAttachments);
      Alert.alert(translate('app-cards:composer.startFailed'), cause instanceof Error ? cause.message : String(cause));
    }
    finally { submitting.current = false; setPending(false); }

  };
  const chip = (label: string, content: React.ReactNode, mode: 'folder' | 'execution') => <CompactTouchTarget
    testID={`card-${mode}-chip`} surfaceTestID={`card-${mode}-chip-visual`}
    accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    frameStyle={styles.chipFrame} surfaceStyle={[styles.chip, disabled && styles.disabled]}
    onPress={() => setSelecting(mode)}>
    <Text style={styles.chipText} numberOfLines={1}>{content} ▾</Text>
  </CompactTouchTarget>;
  return <>
    <PlannerForegroundCard testID="card-composer" role="chrome" style={styles.frame} cornerRadius={t.radius.root}>
      <View testID="card-composer-layout" style={styles.composerLayout}>
        <View testID="card-composer-chips" style={styles.chips}>
          {chip(translate('cards:selectFolder'), `📁 ${folders.find((folder) => folder.id === value.folderId)?.name ?? translate('cards:selectFolder')}`, 'folder')}
          {chip(translate('app-cards:target.choose'), <>{value.agentId ? labels.selectedAgentName : translate('cards:agent')} · {labels.selectedNodeName || value.nodeId || settings.nodeId} · <SelectedModelPresetName selection={labels} /></>, 'execution')}
          {onCollapse ? <View style={{ marginLeft: 'auto' }}><GlassButton testID="card-composer-collapse"
            surfaceTestID="card-composer-collapse-surface" accessibilityLabel={translate('app-cards:composer.collapse')} iconOnly size="compact"
            borderRadius={t.foundation.radius.capsule} onPress={onCollapse}>
            <Ionicons name="chevron-down" size={t.iconSize.compact} color={t.colors.textSecondary} />
          </GlassButton></View> : null}
        </View>
        <ChatComposer embedded surface="none" input={text} onChangeInput={setText} placeholder={translate('app-cards:composer.startPlaceholder')} inputAccessibilityLabel={translate('cards:firstSessionMessage')}
          sendAccessibilityLabel={translate('cards:startSession')} onPickAttachment={attachments.pickAttachment} onSend={() => { void submit(); }}
          uploading={attachments.uploading} sending={pending} disabled={pending || !api} sendDisabled={!canSend} voiceControls={null}
          onInputRef={input => { inputRef.current = input; }} />
        <AttachmentChips attachments={attachments.attachments} onRemove={attachments.removeAttachment} disabled={disabled}
          styles={{ ...chat, attachmentRow: { ...chat.attachmentRow, paddingHorizontal: 0, paddingTop: 0 },
            attachmentName: { ...chat.attachmentName, ...t.foundation.typography.meta } }}
          textSecondaryColor={t.colors.textSecondary} textMutedColor={t.colors.textMuted} />
      </View>
    </PlannerForegroundCard>
    {selecting === 'folder' ? <FolderSelectionSheet api={api} onClose={() => setSelecting(null)} onSelect={(folderId) => {
      const next = { ...value, folderId }; setAssignment(next); settings.setCardAssignment(settings.serverUrl, next);
    }} /> : null}
    {selecting === 'execution' ? <ExecutionSelectionSheet api={api} value={value} onClose={() => setSelecting(null)} onSave={(next) => {
      setAssignment(next); settings.setCardAssignment(settings.serverUrl, next);
    }} /> : null}
  </>;
}
