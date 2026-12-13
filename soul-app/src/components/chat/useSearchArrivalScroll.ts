import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlatList, View } from 'react-native';
import type { ArrivalSegment } from './searchArrivalSegment';
import type { ChatRenderItem } from './groupChatEvents';
import { extractEventCopyText } from '../events/eventActions';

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
  const onOffset = useCallback((y: number) => {
    offset.current = y;
    const range = bounds.current;
    if (range) setOutside(y < range.low || y > range.high);
  }, []);
  const pending = useRef<{
    frame: number;
    timer?: ReturnType<typeof setTimeout>;
    failed: boolean;
    attempt: () => void;
  } | null>(null);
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
    let attempts = 0;
    function finish() {
      if (pending.current !== job) return;
      pending.current = null;
      completed.current = request;
      handled?.(sessionId!, eventId!);
    }
    function align() {
      if (pending.current !== job) return;
      const viewport = list.current?.getNativeScrollRef?.();
      const cell = cellRef.current;
      if (!cell || !viewport) {
        job.attempt();
        return;
      }
      if (!('measureInWindow' in viewport)) {
        finish();
        return;
      }
      viewport.measureInWindow((_, top, __, height) => {
        cell.measureInWindow((_, y, __, size) => {
          if (pending.current !== job) return;
          const center = (anchor: number) => {
            if (pending.current !== job) return;
            const point = offset.current + top + height - anchor;
            bounds.current = { low: point - height, high: point };
            setOutside(false);
            list.current?.scrollToOffset({ offset: Math.max(0, point - height / 2), animated: false });
            finish();
          };
          const fallback = y + size * (size > height ? 1 - position : 0.5);
          const segment = segmentRef.current;
          if (!segment || size <= height) {
            center(fallback);
            return;
          }
          segment.view.measureInWindow((_, start, __, length) => {
            center(length > 0 ? start + length * (length > height ? segment.fraction : 0.5) : fallback);
          });
        });
      });
    }
    const job = {
      frame: 0,
      failed: false,
      attempt() {
        if (pending.current !== job) return;
        attempts++;
        job.failed = false;
        list.current?.scrollToIndex({ index, animated: false, viewPosition: position });
        if (pending.current !== job) return;
        if (job.failed && attempts < 10) {
          pending.current.timer = setTimeout(job.attempt, 60);
          return;
        }
        if (job.failed || attempts >= 10) {
          pending.current = null;
          return;
        }
        if (!list.current?.getNativeScrollRef) finish();
        else pending.current.timer = setTimeout(align, 150);
      },
    };
    pending.current = job;
    job.frame = requestAnimationFrame(job.attempt);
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
