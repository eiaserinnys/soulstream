import { useState } from 'react';
import { useDeviceType } from '../theme';
import { CardCreateSheet } from '../components/planner/CardCreateSheet';
import { CardAssignmentSheet } from '../components/planner/CardAssignmentSheet';
import { FolderSelectionSheet } from '../components/planner/FolderSelectionSheet';
import { ExecutionSelectionSheet } from '../components/planner/ExecutionSelectionSheet';
import { NewFolderSheet } from '../components/planner/NewFolderSheet';
import { SessionSuccessionSheet } from '../components/planner/SessionSuccessionSheet';
import { SessionSuccessionDiagnosticFallback } from '../components/planner/SessionSuccessionDiagnosticFallback';
import { SearchFilterModal } from '../components/search/SearchFilterModal';
import { SettingsOptionRow } from '../components/settings/SettingsOptionRow';
import { SettingsModal } from '../components/settings/SettingsModal';
import { CardStatusMenu } from '../components/planner/CardStatusMenu';
import { AttachmentPreviewModal } from '../components/AttachmentPreviewModal';
import { SearchArrivalRecordCard } from '../components/chat/SearchArrivalRecordCard';
import { SearchMatchSheet } from '../components/search/SearchMatchSheet';
import { attachmentDialogueItems } from './ReviewAttachments';
import { ImageViewerModal } from '../components/ImageViewerModal';
import { DEFAULT_SEARCH_FILTERS } from '../../../packages/search-contract/src/search_model';
import { createSessionSuccessionFailureRecord } from '../lib/session-succession-diagnostics';
import { createPlannerMutationPort } from '../api/plannerMutationPort';
import { makeCard, message } from './fixtures';
import { ApiHttpError } from '../api/clientCore';
import type { ApiClient } from '../api/client';
import { dialogueApi, dialogueChildFolder, dialogueFolder, dialogueFolders } from './dialogue-fixtures';
import { withFailingFolderContext, withOfflineFolderNode, withSlowFolderNodes } from './folder-context-fixtures';
import { PlannerAtomContextPicker } from '../components/planner/PlannerAtomContextPicker';
import { AppModalSurface } from '../components/AppModalSurface';
import { type DialogueSample } from './dialogue-inventory';
import { ReviewDialogueOwners } from './ReviewDialogueOwners';
import { ReviewPersistentEntry } from './ReviewPersistentEntry';

const assignment = { folderId: 'public-project', nodeId: 'public-node', agentId: 'public-agent', modelPreset: 'public-model' as string | null };
const exhaustedSample = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('exhausted');
// The 「새 폴더」 sample also opens the same sheet as a top-level folder, as folder settings, or its reference picker;
//  makes the folder context reads of these sheets and 「새 세션」 fail.
const folderSheetVariant = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('folderSheet');
const contextFail = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('contextFail') === '1';
// 「새 세션」 with a quota-exhausted default model, and 「카드 상태」 whose start is refused by the server reason code.
const reasonSample = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('reasonSample');
const baseApi = contextFail ? withFailingFolderContext(dialogueApi) : withOfflineFolderNode(withSlowFolderNodes(dialogueApi));
const startCard = { ...makeCard('todo'), nodeId: 'public-node', modelPreset: 'public-model' };
const reasonApi: typeof baseApi = reasonSample === 'model' ? { ...baseApi, listModelPresets: async (nodeId: string) => ({
  model_presets: (await baseApi.listModelPresets(nodeId)).model_presets.map(preset => preset.id !== 'public-model' ? preset : {
    ...preset, label: 'Codex - 6.1 Quebec', reason: 'quota_exhausted', reason_window: 'seven_day' as const, quota_label: 'Model A', reason_label: '7일 (Model A) 사용량 제한',
    resets_at: new Date(2030, 10, 28, 12, 20).toISOString() }) }) } : baseApi;
const effortSample = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('effortSample') === '1';
const api: typeof baseApi = effortSample ? { ...reasonApi, listModelPresets: async (nodeId: string) => ({
  model_presets: (await reasonApi.listModelPresets(nodeId)).model_presets.map(preset => preset.id !== 'public-model' ? preset
    : { ...preset, supported_efforts: ['low', 'medium', 'high'] }) }) } : reasonApi;
const startRefusedApi = { ...baseApi,
  getCard: async () => ({ card: startCard, reports: [], questions: [], sessions: [] }),
  executeCard: async () => { throw new ApiHttpError('start refused', 422, JSON.stringify({ detail: { error: {
    code: 'CARD_EXECUTION_ERROR', message: '실행 시작에 실패했습니다. 같은 담당 세션에서 다시 실행하세요.', reason: 'start_failed' } } })); },
} as unknown as ApiClient;
const exhaustedAssignments: Record<string, typeof assignment> = {
  direct: { ...assignment, modelPreset: 'public-exhausted-model' },
  auto: { ...assignment, agentId: 'public-exhausted-agent', modelPreset: null },
  'direct-long': { ...assignment, modelPreset: 'public-exhausted-long-model' },
  'auto-long': { ...assignment, agentId: 'public-exhausted-long-agent', modelPreset: null },
};
const reviewAssignment = (exhaustedSample && exhaustedAssignments[exhaustedSample]) || assignment;
const searchArrivalRecordApi = {
  getSessionEvent: async () => message('user_message', '도착 지점의 원문 글입니다.'),
};
const searchBandMatches = [
  { event_id: 42, event_type: 'user_message', excerpt: '도착 지점의 원문 글입니다.', source: 'message' },
  { event_id: 43, event_type: 'assistant_message', excerpt: '같은 검색어가 들어간 응답 글입니다.', source: 'message' },
];

// Both the section and single-frame preview mount the same original owners.
export function ReviewDialogueSurface({ opened, onClose, onResult, preview = false }: {
  opened: DialogueSample | null; onClose(): void; onResult(message: string): void; preview?: boolean;
}) {
  const tablet = useDeviceType() !== 'phone';
  const [filters, setFilters] = useState({ ...DEFAULT_SEARCH_FILTERS });
  const close = onClose;
  const setResult = onResult;
  const saved = (message: string) => { setResult(message); close(); };
  return <>
      {opened === 'card-create' ? <CardCreateSheet api={api} folderId="public-project" onClose={close} /> : null}
      {opened === 'assignment' ? <CardAssignmentSheet api={api} value={reviewAssignment} mode="edit" onClose={close} onSave={async value => saved('메모리 담당: ' + value.agentId)} /> : null}
      {opened === 'folder-picker' ? <FolderSelectionSheet api={api} onClose={close} onSelect={id => saved('선택: ' + id)} /> : null}
      {opened === 'execution-picker' ? <ExecutionSelectionSheet api={api} value={reviewAssignment} onClose={close} onSave={value => saved('메모리 실행: ' + value.agentId)} /> : null}
      {opened === 'folder-create' && (folderSheetVariant === null || folderSheetVariant === 'root') ? <NewFolderSheet visible api={api} folders={dialogueFolders}
        target={{ kind: 'create', parentProjectPageId: folderSheetVariant === 'root' ? null : 'public-page' }} onClose={close}
        onSubmit={async input => { const response = await createPlannerMutationPort(api).createFolder(input); setResult('메모리 폴더: ' + response.folder.name); return response; }} /> : null}
      {opened === 'folder-create' && folderSheetVariant === 'settings' ? <NewFolderSheet visible api={api} folders={dialogueFolders} target={{ kind: 'edit', folder: dialogueChildFolder }}
        onClose={close} onSave={async input => saved('메모리 폴더 설정: ' + input.draft.title)} /> : null}
      {opened === 'folder-create' && folderSheetVariant === 'picker' ? <AppModalSurface visible variant="expanded" modalId="modal_new_task" presentationStyle="pageSheet"
        onRequestClose={close} safeAreaTestID="reference-picker-safe-area">
        <PlannerAtomContextPicker visible api={api} onClose={close} onPicked={picked => setResult('메모리 참고 자료: ' + picked.nodeTitle)} />
      </AppModalSurface> : null}
      {opened === 'session-create' ? <SessionSuccessionSheet visible api={api} folder={dialogueFolder} predecessorSessionId="public-idle" onClose={close} onCreated={id => setResult('메모리 세션: ' + id)} /> : null}
      {opened === 'session-diagnostic' ? <SessionSuccessionDiagnosticFallback visible api={api} folder={dialogueFolder} predecessorSessionId="public-idle" onClose={close} onCreated={id => saved('메모리 진단 세션: ' + id)}
        failure={createSessionSuccessionFailureRecord({ folderId: 'public-project', folderPageId: 'public-page', projectPageId: 'public-page', phase: 'render', error: new Error('공개 예시: 새 세션 화면을 열지 못했습니다.'), visible: true, predecessorSessionId: 'public-idle', folderBlockCount: 0, folderSessionCount: 1 })} /> : null}
      {opened === 'search-filter' ? <SearchFilterModal visible tablet={tablet} filters={filters} scope="all" folders={dialogueFolders} nodeIds={['public-node']} backends={['codex', 'claude']}
        onChange={value => { setFilters(current => ({ ...current, ...value })); setResult('검색 필터 변경'); }} onClose={close} /> : null}
      {opened === 'settings-target' ? <SettingsOptionRow selected="public-node-1" label="실행 노드" emptyLabel="노드 없음" options={Array.from({ length: 8 }, (_, index) => ({ id: `public-node-${index + 1}`, label: `public-node-${index + 1}` }))} onSelect={id => saved('선택: ' + id)}/> : null}
      {opened === 'settings' ? <SettingsModal visible onClose={close} /> : null}
      {opened === 'persistent-select' ? <ReviewPersistentEntry onOpen={() => saved('영구 세션 선택')} /> : null}
      {opened === 'card-status' && reasonSample !== 'startRefused' ? <CardStatusMenu api={api} card={makeCard('todo')} onClose={close} /> : null}
      {opened === 'card-status' && reasonSample === 'startRefused' ? <CardStatusMenu api={startRefusedApi} card={startCard} requestedStatus="running" onClose={close} /> : null}
      {opened === 'attachment-preview' ? <AttachmentPreviewModal item={attachmentDialogueItems[0]} items={attachmentDialogueItems} onClose={close} /> : null}
      {opened === 'image-viewer' ? <ImageViewerModal sources={[require('../../assets/icon.png')]} initialIndex={0} onClose={close} /> : null}
      {opened === 'search-arrival-record' ? <SearchArrivalRecordCard sessionId="public-idle" eventId={42} query="도착"
        api={searchArrivalRecordApi} defaultExpanded onFindMore={() => setResult('검색 도착 원문: 더 찾기')} /> : null}
      {opened === 'search-band-evidence' ? <SearchMatchSheet visible matches={searchBandMatches} selectedIndex={0} query="도착"
        onSelect={index => saved('검색 결과 근거: ' + searchBandMatches[index]?.event_id)} onClose={close} /> : null}
      <ReviewDialogueOwners opened={opened} preview={preview} onClose={close} />
  </>;
}
