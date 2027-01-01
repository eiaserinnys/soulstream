import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import type { OrchestratorNode } from "../store/orchestrator-store";
import { HomePasDock, type HomePasDockHandle, type HomePasDockMode } from "./HomePasDock";
import { ManagerCockpit } from "./ManagerCockpit";

const SPLIT_KEY = "soulstream:home-cockpit-split:v1";
const SPLIT_MIN = 30;
const SPLIT_MAX = 78;
const SPLIT_DEFAULT = 60;
const SPLIT_STEP = 4;

type MobileSegment = "cockpit" | "pas";

function clampSplit(value: number): number {
  if (!Number.isFinite(value)) return SPLIT_DEFAULT;
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(value)));
}

function readSplit(): number {
  try {
    const raw = window.localStorage.getItem(SPLIT_KEY);
    if (raw === null) return SPLIT_DEFAULT;
    return clampSplit(Number(raw));
  } catch {
    return SPLIT_DEFAULT;
  }
}

export interface CardHomeProps {
  cards: readonly CardRow[];
  folders: readonly CatalogFolder[];
  nodes: ReadonlyMap<string, OrchestratorNode>;
  nodeConnectivity: SessionNodeConnectivity;
  aiStatus?: ReactNode;
  loading?: boolean;
  error?: string | null;
  onRetry?(): void;
  onOpenCard(cardId: string): void;
  onOpenFolder?(folderId: string): void;
  email: string | null;
  isAdmin: boolean;
  isMobile: boolean;
  onConnectionError?(): void;
  onCreate(): void;
  onOpenCodingAgents(): void;
  pasRef?: RefObject<HomePasDockHandle | null>;
}

export function CardHome({
  cards,
  folders,
  nodes,
  nodeConnectivity,
  aiStatus,
  loading = false,
  error = null,
  onRetry,
  onOpenCard,
  onOpenFolder,
  email,
  isAdmin,
  isMobile,
  onConnectionError,
  onCreate,
  onOpenCodingAgents,
  pasRef,
}: CardHomeProps) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const draggingPointer = useRef<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [split, setSplit] = useState(readSplit);
  const [dragging, setDragging] = useState(false);
  const [mode, setMode] = useState<HomePasDockMode>("default");
  const [segment, setSegment] = useState<MobileSegment>("cockpit");

  useEffect(() => {
    try {
      window.localStorage.setItem(SPLIT_KEY, String(split));
    } catch {
    }
  }, [split]);

  useEffect(() => () => { dragCleanupRef.current?.(); }, []);

  const splitEnabled = mode === "default";
  const restore = useCallback(() => {
    if (mode !== "default") setMode("default");
    if (isMobile) setSegment("pas");
    pasRef?.current?.focusInput();
  }, [isMobile, mode, pasRef]);

  const updateFromPointer = useCallback((clientY: number) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;
    setSplit(clampSplit(((clientY - rect.top) / rect.height) * 100));
  }, []);

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!splitEnabled || event.button !== 0) return;
    event.preventDefault();
    draggingPointer.current = event.pointerId;
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const onMove = (moveEvent: globalThis.PointerEvent) => {
      if (draggingPointer.current !== moveEvent.pointerId) return;
      updateFromPointer(moveEvent.clientY);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      dragCleanupRef.current = null;
      draggingPointer.current = null;
      setDragging(false);
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  }, [splitEnabled, updateFromPointer]);

  const endPointer = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (draggingPointer.current !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    dragCleanupRef.current?.();
  }, []);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!splitEnabled) return;
    if (event.key === "ArrowUp") setSplit(value => clampSplit(value - SPLIT_STEP));
    else if (event.key === "ArrowDown") setSplit(value => clampSplit(value + SPLIT_STEP));
    else if (event.key === "Home") setSplit(SPLIT_MIN);
    else if (event.key === "End") setSplit(SPLIT_MAX);
    else if (event.key === "Enter") setSplit(SPLIT_DEFAULT);
    else return;
    event.preventDefault();
  }, [splitEnabled]);

  const insertReference = useCallback((cardNumber: number) => {
    pasRef?.current?.insertReference(cardNumber);
  }, [pasRef]);

  return <div
    ref={rootRef}
    className="v3-planner-column v3-planner-column--daily v3-card-home"
    data-testid="card-home"
    data-pas={mode}
    data-mseg={segment}
    data-resizing={dragging ? "true" : undefined}
    style={{ "--split": String(split) } as CSSProperties}
  >
    <div className="v3-home-segments" role="group" aria-label={t("cards.homePas.segment")}>
      <button type="button" className="v3-home-segment" data-testid="home-segment-cockpit"
        aria-pressed={segment === "cockpit"} onClick={() => setSegment("cockpit")}>
        {t("cards.homePas.segmentCockpit")}
      </button>
      <button type="button" className="v3-home-segment" data-testid="home-segment-pas"
        aria-pressed={segment === "pas"} onClick={() => { if (mode === "collapsed") setMode("default"); setSegment("pas"); }}>
        {t("cards.homePas.segmentPas")}
      </button>
    </div>
    <ManagerCockpit aiStatus={aiStatus}
      cards={cards}
      folders={folders}
      nodes={nodes}
      nodeConnectivity={nodeConnectivity}
      loading={loading}
      error={error}
      onRetry={onRetry}
      expanded={mode === "expanded"}
      onOpenCard={onOpenCard}
      onOpenFolder={onOpenFolder}
      onInsertRef={insertReference}
    />
    <div
      className="v3-home-splitter"
      data-testid="home-splitter"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("cards.cockpit.separator")}
      aria-valuemin={SPLIT_MIN}
      aria-valuemax={SPLIT_MAX}
      aria-valuenow={split}
      aria-valuetext={`${split}%`}
      aria-disabled={splitEnabled ? undefined : "true"}
      tabIndex={splitEnabled ? 0 : -1}
      title={t("cards.cockpit.splitHint")}
      onPointerDown={onPointerDown}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onLostPointerCapture={endPointer}
      onDoubleClick={() => { if (splitEnabled) setSplit(SPLIT_DEFAULT); }}
      onKeyDown={onKeyDown}
    >
      <span className="v3-home-splitter-grip" aria-hidden="true" />
    </div>
    <HomePasDock
      ref={pasRef}
      email={email}
      isAdmin={isAdmin}
      isMobile={isMobile}
      mode={mode}
      onModeChange={setMode}
      onRestore={restore}
      isNodeConnected={nodeId => nodeConnectivity.ready
        ? nodeConnectivity.connectedNodeIds.has(nodeId)
        : nodes.get(nodeId)?.status === "connected"}
      onConnectionError={onConnectionError}
      onCreate={onCreate}
      onOpenCodingAgents={onOpenCodingAgents}
      showRestore={isMobile && segment === "cockpit"}
    />
  </div>;
}
