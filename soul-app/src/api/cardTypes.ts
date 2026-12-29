import type { CatalogFolder, Session } from './types';
import type { CardColor } from '../../../packages/wire-schema/src/card_colors';
import type { AttachmentDescriptor } from '../../../packages/wire-schema/src/attachments';
import type { CardQuestionAttachment, CardQuestionKind, CardQuestionOption } from '../../../packages/wire-schema/src/card_questions';
import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import type { CardAttachment } from '../../../packages/wire-schema/src/card_attachments';
import type { CardDependency } from '../../../packages/wire-schema/src/card_dependency_display';
import type { CardItemDisplay } from '../../../packages/wire-schema/src/card_item_display';
import type { CardCheck, CardCloseWhen, CardVerdict } from '../../../packages/wire-schema/src/card_item_check';

export type CardAttachmentAssetEvidence =
  | {
    type: 'image' | 'link';
    label: string;
    url: string;
    attachment_id: string;
    descriptor: AttachmentDescriptor;
    read_context: { type: 'card'; id: string };
    previewUrl: string | null;
    originalUrl: string;
    posterUrl?: string | null;
    durationMs?: number | null;
  }
  | {
    type: 'image' | 'link';
    label: string;
    url: '';
    attachment_id: string;
    read_context: { type: 'card'; id: string };
    availability: 'missing' | 'unavailable';
    previewUrl: null;
    originalUrl: '';
  };

export type CardAttachmentEvidence =
  | { type: 'image' | 'link'; url: string; label: string }
  | CardAttachmentAssetEvidence;

export interface CardCheckItem {
  id: number;
  title: string;
  state: 'todo' | 'doing' | 'done' | 'dropped';
  result: string | null;
  evidence: CardAttachmentEvidence[];
  caveat: string | null;
  rev: number;
  confirmed: { at: string; rev: number } | null;
  fixOpen: number;
  reopened: string | null;
  from: { commentId: string; kind: 'comment' | 'spoken'; at: string } | null;
  createdAt: string;
  reportedAt: string | null;
  display: CardItemDisplay;
  check?: CardCheck | null;
  verdict?: CardVerdict;
  machinePassed?: boolean;
  effectiveCheck?: CardCheck | null;
}
export interface CardNow {
  system?: import('../../../packages/wire-schema/src/card_now').CardNowSystem | null;
  text: string;
  turn: 'agent' | 'user' | 'outside';
  ask: string | null;
  updatedAt: string;
  sessionId: string;
}
export interface CardNowHistoryEntry {
  system?: CardNow['system'];
  id: string;
  text: string;
  turn: CardNow['turn'];
  ask: string | null;
  at: string;
}
export interface CardDto {
  id: string;
  summaryOnly?: true;
  /** Older server responses omit this field. */
  number?: number | null;
  color?: CardColor;
  folderId: string;
  title: string;
  request: string;
  /** Older server responses omit this field; readers treat omission as []. */
  attachments?: CardAttachment[];
  brief: string;
  status: CardStatus;
  positionKey: string;
  queuePositionKey: string | null;
  blockedKind: 'limit' | 'question' | 'no_report' | null;
  blockedDetail: string | null;
  assigneeKind: 'agent' | 'human' | 'session' | null;
  assigneeAgentId: string | null;
  /** Assignee display info the server attaches to list and detail rows. */
  assigneeAgent?: { agentId: string; nodeId: string | null; agentName: string | null; portraitUrl?: string | null; modelPreset?: string | null; modelLabel?: string | null } | null;
  assigneeSessionId: string | null;
  assigneeUserId: string | null;
  nodeId: string | null;
  modelPreset: string | null;
  archived: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  statusChangedAt?: string;
  completedAt?: string | null;
  /** 검증 대기 카드가 스스로 다시 확인하는 시각. Older responses omit it. */
  wakeAt?: string | null;
  /** 검증 대기 카드가 기다리는 대상. Older responses omit it. */
  waitingFor?: string | null;
  latestActivity?: { kind: 'instruction' | 'report'; body: string; format: 'markdown' | 'html'; createdAt: string } | null;
  /** Omitted by older server responses. */
  items?: CardCheckItem[];
  /** Omitted by older server responses. */
  now?: CardNow | null;
  /** 사용자가 답변을 미뤄 둔 시각(ISO). 없거나 null이면 미루지 않았다. Older responses omit it. */
  snoozedUntil?: string | null;
  /** 선행 카드가 있을 때만 실린다. Older server responses omit it. */
  dependsOn?: CardDependency[];
  closeWhen?: CardCloseWhen;
}
export interface CardReport {
  id: string;
  cardId: string;
  title: string;
  format: 'html' | 'markdown';
  body: string;
  sessionId?: string | null;
  createdAt: string;
}
export interface CardQuestion {
  id: string;
  cardId: string;
  sessionId: string | null;
  /** 정할 것 한 줄(40자까지). 옛 질문에는 없다. */
  title?: string | null;
  text: string;
  /** 없으면 choice. */
  kind?: CardQuestionKind;
  /** 없으면 options의 이름만 있는 선택지로 읽는다. */
  optionDetails?: CardQuestionOption[];
  /** 옛 호환 label 배열. */
  options: string[] | null;
  attachments?: CardQuestionAttachment[];
  answer: string | null;
  /** 선택 답이면 고른 이름, 글 답이면 null. 옛 답에는 없다. */
  selectedOption?: string | null;
  askedAt: string;
  answeredAt?: string | null;
  withdrawnAt?: string | null;
  withdrawalReason?: string | null;
  /** 고친 횟수(1부터). */
  revision?: number;
  revisedAt?: string | null;
}
export interface CardComment {
  id: string;
  cardId: string;
  authorKind: 'user' | 'agent';
  authorId: string | null;
  sessionId: string | null;
  kind: 'comment' | 'spoken' | 'note';
  itemId?: number | null;
  /** 이 질문에 묶인 되묻기, 덧붙임, 담당 답. */
  questionId?: string | null;
  body: string;
  createdAt: string;
}
/** 카드 상태가 바뀐 기록. 서버가 오래된 순으로 준다. */
export interface CardStatusHistoryEntry {
  status: CardStatus;
  at: string;
  actorKind: string;
  sessionId: string | null;
}
export interface CardDetail {
  progress?: import('../../../packages/soul-ui/src/lib/pas-report-thread-core').CardProgress;
  progressError?: boolean;
  card: CardDto;
  reports: CardReport[];
  comments?: CardComment[];
  questions: CardQuestion[];
  sessions: Session[];
  descendantSessions?: Session[];
  detachAgents?: import('../../../packages/soul-ui/src/cards/detach-agents').DetachSummary | null;
  detachedSessions?: Session[];
  notes?: CardComment[];
  nowHistory?: CardNowHistoryEntry[];
  /** Omitted by older server responses. */
  statusHistory?: CardStatusHistoryEntry[];
}
type CardSessionWire = Omit<Session, 'agentSessionId' | 'nodeId' | 'updatedAt'> & { sessionId: string; nodeId: string | null; updatedAt?: string };
export interface CardDetailWire extends Omit<CardDetail, 'sessions' | 'descendantSessions' | 'detachedSessions'> {
  sessions: CardSessionWire[];
  descendantSessions?: CardSessionWire[];
  detachedSessions?: CardSessionWire[];
}
export interface FolderSnapshot { folder: CatalogFolder; cards: CardDto[] }
export interface CardMutationResult { folderId: string; card: CardDto | null }
export interface CardAssignment {
  folderId: string;
  nodeId: string | null;
  agentId: string | null;
  modelPreset: string | null;
}
export interface CardPatch {
  color?: CardColor;
  title?: string;
  assignee?: { kind: 'agent' | 'human' | 'session' | null; agentId?: string | null; userId?: string | null; sessionId?: string | null } | null;
  nodeId?: string | null;
  modelPreset?: string | null;
  /** 답변 미루기 시각(ISO). null이면 미루기를 해제한다. */
  snoozedUntil?: string | null;
}

export interface CardExecutionResult extends CardMutationResult {card:CardDto;execution:{requestId:string;sessionId:string;state:'started'|'already_running'|'pending'}}
