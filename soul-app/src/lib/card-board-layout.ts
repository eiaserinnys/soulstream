import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import { completedGridLayout } from '../../../packages/soul-ui/src/cards/completed-cards';
import { cardBoardStatusLabel } from '../../../packages/soul-ui/src/lib/card-board-status-labels';
import { translateShared } from '../i18n/appI18n';
import { exhaustiveList } from '../../../packages/soul-ui/src/shared/exhaustive';

const BOARD_STATUSES = exhaustiveList<CardStatus>()([
  'todo', 'queued', 'running', 'blocked', 'awaiting_verification', 'supervisor_review', 'review', 'on_hold', 'done', 'cancelled',
]).filter(status => status !== 'supervisor_review');
export function boardColumns(): (readonly [CardStatus, string])[] {
  return BOARD_STATUSES.map((status) => [status, cardBoardStatusLabel(status, translateShared)] as const);
}
/** 검증 대기는 담당이 스스로 기다리는 상태라 손으로 옮길 수 있는 목적지가 아니다. */
export function manualStatusColumns(): (readonly [CardStatus, string])[] {
  return boardColumns().filter(([status]) => status !== 'awaiting_verification');
}
export const BOARD_LONG_PRESS_MS = 350;
export const BOARD_DRAG_SLOP = 8; // Existing queue gesture threshold.
export type BoardFrame = { x: number; y: number; width: number; height: number };
export type BoardPosition = { x: number; lane?: CardStatus; lanes: Partial<Record<CardStatus, number>> };
export function boardVisibleColumns(includeCompleted: boolean) {
  return boardColumns().filter(([status]) => includeCompleted || (status !== 'done' && status !== 'cancelled'));
}

export function boardLaneGeometry(viewport: number, paperWidth: number, inset: number, phone: boolean,
  columns?:readonly (readonly [CardStatus,string])[],gridGap=inset,outerPadding=phone?inset:0,alignEnd=!phone) {
  const laneWidth = paperWidth + inset * 2;
  const gap = phone ? inset : inset * 3;
  const outerInset=outerPadding;
  const doneIndex = columns?.findIndex(([status]) => status === 'done') ?? -1;
  const reviewIndex = columns?.findIndex(([status]) => status === 'review') ?? -1;
  const defaultIndex = reviewIndex >= 0 ? reviewIndex : 0;
  const precedingWidth = !phone && doneIndex >= 0 ? Math.max(0, doneIndex - defaultIndex) * (laneWidth + gap) : 0;
  const completed=completedGridLayout(viewport-outerInset*2-precedingWidth,paperWidth,gridGap,inset);
  let start=0;
  const lanes=(columns??boardColumns()).map(([status])=>{
    const width=columns&&status==='done'?completed.width:laneWidth;
    const lane={status,start,width};start+=width+gap;return lane;
  });
  const naturalMax=Math.max(0,start-gap+outerInset*2-viewport);
  const maxScroll=alignEnd?(lanes.find(lane=>lane.start>=naturalMax)?.start??naturalMax):naturalMax;
  const trailingSpace=maxScroll-naturalMax;
  return { laneWidth, gap, stride: laneWidth + gap, inset: outerInset,lanes,maxScroll,trailingSpace,completedColumns:completed.columns };
}

export function boardLaneOffset(index: number, viewport: number, geometry: ReturnType<typeof boardLaneGeometry>, count: number) {
  if (count <= 0 || index < 0 || index >= count || geometry.lanes.length < count) return 0;
  return Math.max(0, Math.min(geometry.maxScroll, geometry.lanes[index].start));
}

export function boardSnapOffsets(viewport: number, geometry: ReturnType<typeof boardLaneGeometry>, count: number) {
  return [...new Set(Array.from({ length: count }, (_, index) => boardLaneOffset(index, viewport, geometry, count)))];
}

export function boardNearestLane(offset: number, offsets: readonly number[]) {
  if (offsets.length === 0) return 0;
  return offsets.reduce((nearest, value, index) => Math.abs(value - offset) <= Math.abs(offsets[nearest] - offset) ? index : nearest, 0);
}

export function boardDropStatus(x: number, y: number, frame: BoardFrame, geometry: ReturnType<typeof boardLaneGeometry>,
  scrollX: number, from: CardStatus, columns: readonly (readonly [CardStatus, string])[] = boardColumns()): CardStatus | null {
  if (x < frame.x || x > frame.x + frame.width || y < frame.y || y > frame.y + frame.height) return null;
  const local = x - frame.x + scrollX - geometry.inset;
  const index = geometry.lanes.slice(0,columns.length).findIndex(lane=>local>=lane.start&&local<=lane.start+lane.width);
  if (index < 0) return null;
  const next = columns[index][0];
  if (next === 'awaiting_verification') return null;
  return next === from && next !== 'running' ? null : next;
}
