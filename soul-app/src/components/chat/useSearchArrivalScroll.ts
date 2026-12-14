import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlatList, View } from 'react-native';
import type { ArrivalSegment } from './searchArrivalSegment';
import type { ChatRenderItem } from './groupChatEvents';
import { extractEventCopyText } from '../events/eventActions';

const RETRY_MS = 60;
const SETTLE_MS = 120;
const MAX_INDEX_ATTEMPTS = 10;
const MAX_ALIGNS = 5;
const ARRIVAL_DEADLINE_MS = 3000;

type Options = {
  list: React.RefObject<FlatList<ChatRenderItem> | null>;
  sessionId?: string;
  eventId: number | null;
  request: string | null;
  index: number;
  item?: ChatRenderItem;
  query?: string;
  suspend: () => void;
  handled?: (sessionId: string, eventId: number) => void;
};

type Placement = { point: number; height: number; anchor: number; visible: boolean };

type ArrivalJob = {
  frame: number;
  timer?: ReturnType<typeof setTimeout>;
  failed: boolean;
  requestedOffset: number | null;
  movedByOthers: boolean;
};

function invertedPosition(item: ChatRenderItem | undefined, query?: string) {
  if (!query || item?.kind !== 'event') return 0.5;
  const text = extractEventCopyText(item.event);
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (start < 0) return 1;
  return 1 - (start + query.length / 2) / text.length;
}

export function useSearchArrivalScroll({
  list, sessionId, eventId, request, index, item, query, suspend, handled,
}: Options) {
  const position = invertedPosition(item, query);
  const cellRef = useRef<View>(null);
  const segmentRef = useRef<ArrivalSegment | null>(null);
  const arrivalRef = useMemo(() => ({ cell: cellRef, segment: segmentRef }), []);
  const offset = useRef(0);
  const bounds = useRef<{ low: number; high: number } | null>(null);
  const [outside, setOutside] = useState<boolean>();
  const pending = useRef<ArrivalJob | null>(null);
  const onOffset = useCallback((y: number) => {
    offset.current = y;
    const job = pending.current;
    if (job?.requestedOffset != null && Math.abs(y - job.requestedOffset) > 1) {
      job.movedByOthers = true;
    }
    const range = bounds.current;
    if (range) setOutside(y < range.low || y > range.high);
  }, []);
  const completed = useRef<string | null>(null);
  const cancel = useCallback(() => {
    const job = pending.current;
    pending.current = null;
    if (job) {
      cancelAnimationFrame(job.frame);
      clearTimeout(job.timer);
    }
  }, []);

  const jump = useCallback(() => {
    cancel();
    if (!sessionId || !request || eventId == null || index < 0) return;
    suspend();
    const deadline = Date.now() + ARRIVAL_DEADLINE_MS;
    const job: ArrivalJob = { frame: 0, failed: false, requestedOffset: null, movedByOthers: false };
    let attempts = 0;
    let aligns = 0;
    let settledAnchor: number | null = null;

    function finish() {
      if (pending.current !== job) return;
      pending.current = null;
      completed.current = request;
      handled?.(sessionId!, eventId!);
    }
    function giveUp() {
      if (pending.current !== job) return;
      pending.current = null;
      setOutside(true);
    }
    function later(step: () => void, ms: number) {
      if (pending.current === job) job.timer = setTimeout(step, ms);
    }
    function attempt() {
      if (pending.current !== job) return;
      attempts++;
      job.failed = false;
      job.requestedOffset = null;
      list.current?.scrollToIndex({ index, animated: false, viewPosition: position });
      if (pending.current !== job) return;
      if (job.failed) {
        if (attempts < MAX_INDEX_ATTEMPTS && Date.now() < deadline) later(attempt, RETRY_MS);
        else giveUp();
        return;
      }
      if (!list.current?.getNativeScrollRef) finish();
      else job.frame = requestAnimationFrame(check);
    }
    function measure(
      viewport: Pick<View, 'measureInWindow'>,
      cell: View,
      done: (placement: Placement) => void,
    ) {
      viewport.measureInWindow((_, top, __, height) => {
        cell.measureInWindow((_, y, __, size) => {
          if (pending.current !== job) return;
          const report = (anchor: number) => {
            if (pending.current !== job) return;
            const visible = size <= height
              ? y >= top - 1 && y + size <= top + height + 1
              : anchor >= top && anchor <= top + height;
            done({ point: offset.current + top + height - anchor, height, anchor, visible });
          };
          const fallback = y + size * (size > height ? 1 - position : 0.5);
          const segment = segmentRef.current;
          if (!segment || size <= height) {
            report(fallback);
            return;
          }
          segment.view.measureInWindow((_, start, __, length) => {
            report(length > 0 ? start + length * (length > height ? segment.fraction : 0.5) : fallback);
          });
        });
      });
    }
    function check() {
      if (pending.current !== job) return;
      if (job.movedByOthers) {
        finish();
        return;
      }
      const viewport = list.current?.getNativeScrollRef?.();
      const cell = cellRef.current;
      if (!cell || !viewport) {
        if (attempts < MAX_INDEX_ATTEMPTS && Date.now() < deadline) attempt();
        else giveUp();
        return;
      }
      if (!('measureInWindow' in viewport)) {
        finish();
        return;
      }
      measure(viewport, cell, ({ point, height, anchor, visible }) => {
        if (job.movedByOthers) {
          finish();
          return;
        }
        bounds.current = { low: point - height, high: point };
        if (aligns === 0 || !visible) {
          if (aligns >= MAX_ALIGNS) {
            setOutside(true);
            finish();
            return;
          }
          aligns++;
          settledAnchor = null;
          job.requestedOffset = Math.max(0, point - height / 2);
          setOutside(false);
          list.current?.scrollToOffset({ offset: job.requestedOffset, animated: false });
        } else {
          setOutside(false);
          if (settledAnchor !== null && Math.abs(anchor - settledAnchor) <= 1) {
            finish();
            return;
          }
          settledAnchor = anchor;
        }
        if (Date.now() >= deadline) finish();
        else later(check, SETTLE_MS);
      });
    }
    pending.current = job;
    job.frame = requestAnimationFrame(attempt);
  }, [cancel, eventId, handled, index, list, position, request, sessionId, suspend]);

  useEffect(() => {
    bounds.current = null;
    setOutside(undefined);
    if (completed.current !== request) {
      completed.current = null;
      jump();
    }
    return cancel;
  }, [cancel, jump, request]);

  const failed = useCallback((info: { index: number; averageItemLength: number }) => {
    if (!pending.current) return;
    pending.current.failed = true;
    list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
  }, [list]);

  const drag = useCallback(() => {
    completed.current = request;
    cancel();
    suspend();
  }, [cancel, request, suspend]);
  return { jump, failed, drag, arrivalRef, outside, onOffset };
}
