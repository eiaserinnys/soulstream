import { usePersistentDraft } from '../../hooks/usePersistentDraft';
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import * as Crypto from 'expo-crypto';
import type { ApiClient } from '../../api/client';
import type { CardAssignment } from '../../api/cardTypes';
import { useShallow } from 'zustand/react/shallow';
import { useSettingsStore } from '../../store/settingsStore';
import { useSessionStore } from '../../store/sessionStore';
import { cardOperationId, useCardActions } from '../../hooks/useCardActions';
import { useChatAttachments } from '../../hooks/useChatAttachments';
import { cardFiles } from '../../lib/card-files';
import { ChatComposer } from '../chat/ChatComposer';
import { AttachmentChips } from '../chat/AttachmentChips';
import { makeStyles as makeChatStyles } from '../chat/ChatBody.styles';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { PlannerForegroundCard } from './PlannerForegroundCard';
import { CardAssignmentSheet } from './CardAssignmentSheet';
import { cardStyles } from './Card.styles';
import { TodayCardComposer } from './TodayCardComposer';

export function CardComposer(props: { api: ApiClient | null; folderId?: string; onCreated?(): void; onSessionCreated?(sessionId: string): void; today?: boolean }) {
  return props.today ? <TodayCardComposer api={props.api} onCreated={props.onSessionCreated} /> : <FolderCardComposer {...props} />;
}

function FolderCardComposer({ api, folderId, onCreated }: { api: ApiClient | null; folderId?: string; onCreated?(sessionId?: string): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => cardStyles(t), [t]);
  const chatStyles = useMemo(() => makeChatStyles(t), [t]);
  const settings = useSettingsStore(useShallow((state) => ({
    serverUrl: state.serverUrl,
    nodeId: state.nodeId,
    setCardAssignment: state.setCardAssignment,
  })));
  const folders = useSessionStore((state) => state.catalog.folders);
  const remembered = useSettingsStore((state) => state.cardAssignments[state.serverUrl]);
  const [assignment, setAssignment] = useState<CardAssignment | null>(null);
  const value = assignment ?? { folderId: folderId ?? remembered?.folderId ?? '', nodeId: remembered?.nodeId ?? settings.nodeId,
    agentId: folderId && folderId !== remembered?.folderId ? null : remembered?.agentId ?? null, modelPreset: folderId && folderId !== remembered?.folderId ? null : remembered?.modelPreset ?? null };
  const draft = usePersistentDraft('folder-compose', [folderId ?? 'all'], '');
  const { value: text, setValue: setText } = draft;
  const [selecting, setSelecting] = useState(false);
  const { run, pending } = useCardActions(api);
  const [uploadId, setUploadId] = useState(() => Crypto.randomUUID());
  const attachments = useChatAttachments({ api, sessionId: uploadId, nodeId: value.nodeId ?? settings.nodeId ?? undefined,
    folderId: value.folderId, disabled: pending, reuploadOnNodeChange: true });
  const locked = pending || !attachments.attachmentsReady || !draft.ready;
  const submit = async () => {
    if (!api || !text.trim() || locked) return;
    if (!value.folderId || !value.agentId) { setSelecting(true); return; }
    const submitted = text;
    const submittedAttachments = attachments.attachments;
    let accepted = false;
    const onAccepted = () => { accepted = true; draft.clear(); attachments.clearAttachments(); };
    const ok = await run(() => api.createCard({ folderId: value.folderId, title: submitted.trim().split('\n')[0], request: submitted, queue: true,
      assignee: { kind: 'agent', agentId: value.agentId }, nodeId: value.nodeId, modelPreset: value.modelPreset,
      attachments: cardFiles(submittedAttachments), idempotencyKey: cardOperationId() }), onAccepted);
    if (!ok) {
      if (accepted) {
        setText(current => current && current !== submitted ? `${submitted}\n\n${current}` : submitted);
        attachments.restoreAttachments(submittedAttachments);
      }
      return;
    }
    settings.setCardAssignment(settings.serverUrl, value);
    setUploadId(Crypto.randomUUID()); onCreated?.();
  };
  return <>
    <PlannerForegroundCard testID="card-composer">
      <ChatComposer input={text} onChangeInput={setText} placeholder={translate('app-cards:composer.quickAssign')} inputAccessibilityLabel={translate('app-cards:composer.task')}
        sendAccessibilityLabel={translate('app-cards:composer.assignCard')} onPickAttachment={attachments.pickAttachment} onSend={() => { void submit(); }}
        uploading={attachments.uploading} sending={pending} disabled={pending || !api || !draft.ready} sendDisabled={!attachments.attachmentsReady} voiceControls={null} />
      <AttachmentChips attachments={attachments.attachments} onRemove={attachments.removeAttachment} disabled={pending}
        styles={chatStyles} textSecondaryColor={t.colors.textSecondary} textMutedColor={t.colors.textMuted} />
      <View style={styles.padded}>
        <GlassButton accessibilityLabel={translate('app-cards:composer.chooseTarget')} onPress={() => setSelecting(true)} disabled={!attachments.attachmentsReady || !draft.ready} busy={pending}>
          <Text style={styles.body} numberOfLines={1}>{folders.find((folder) => folder.id === value.folderId)?.name ?? translate('cards:selectFolder')} · {value.agentId ?? translate('app-cards:composer.chooseAssignee')} · {value.nodeId || translate('cards:selectNode')} · {value.modelPreset ?? translate('cards:defaultModel')}</Text>
        </GlassButton>
      </View>
    </PlannerForegroundCard>
    {selecting ? <CardAssignmentSheet api={api} value={value} onClose={() => setSelecting(false)} onSave={async (next) => {
      setAssignment(next); settings.setCardAssignment(settings.serverUrl, next);
    }} /> : null}
  </>;
}
