import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";

export interface CockpitFolderSummary {
  folderId: string;
  folderName: string;
  inProgress: CardRow[];
  waiting: CardRow[];
  latestDone: CardRow | null;
}

export interface CockpitClassification {
  incidents: CardRow[];
  ask: CardRow[];
  accept: CardRow[];
  blocked: CardRow[];
  folders: CockpitFolderSummary[];
}

export interface FolderCardClassification {
  incidents: CardRow[];
  ask: CardRow[];
  accept: CardRow[];
  blocked: CardRow[];
  work: CardRow[];
}

const WAITING_STATUSES = new Set(["queued", "todo"]);
const ACCEPT_STATUSES = new Set(["review", "supervisor_review", "awaiting_verification"]);
const INACTIVE_STATUSES = new Set(["done", "cancelled", "on_hold"]);

function assignedNodeId(card: CardRow): string | null {
  return card.assigneeAgent?.nodeId ?? card.nodeId;
}

function isActive(card: CardRow): boolean {
  return !card.archived && !INACTIVE_STATUSES.has(card.status);
}

function completedTimestamp(card: CardRow): number {
  return Date.parse(card.completedAt ?? card.statusChangedAt ?? card.updatedAt);
}

function classifyActiveCard(
  card: CardRow,
  nodeConnectivity: SessionNodeConnectivity,
): "incidents" | "ask" | "accept" | "blocked" | "work" {
  const nodeId = assignedNodeId(card);
  const nodeDown = nodeConnectivity.ready
    && Boolean(nodeId)
    && !nodeConnectivity.connectedNodeIds.has(nodeId!)
    && (card.status === "running" || card.status === "blocked");
  if (nodeDown || (card.status === "blocked" && card.blockedKind === "no_report")) return "incidents";
  if ((card.status === "blocked" && card.blockedKind === "question") || card.now?.turn === "user") return "ask";
  if (ACCEPT_STATUSES.has(card.status)) return "accept";
  if (card.status === "blocked") return "blocked";
  return "work";
}

export function classifyCockpit(
  cards: readonly CardRow[],
  folders: readonly CatalogFolder[],
  nodeConnectivity: SessionNodeConnectivity,
): CockpitClassification {
  const incidents: CardRow[] = [];
  const ask: CardRow[] = [];
  const accept: CardRow[] = [];
  const blocked: CardRow[] = [];
  for (const card of cards) {
    if (!isActive(card)) continue;
    const zone = classifyActiveCard(card, nodeConnectivity);
    if (zone === "incidents") incidents.push(card);
    else if (zone === "ask") ask.push(card);
    else if (zone === "accept") accept.push(card);
    else if (zone === "blocked") blocked.push(card);
  }
  const folderSummaries: CockpitFolderSummary[] = [];
  for (const folder of folders) {
    if (folder.archived) continue;
    const inFolder = cards.filter(card => card.folderId === folder.id && !card.archived);
    const active = inFolder.filter(isActive);
    const inProgress = active.filter(card => !WAITING_STATUSES.has(card.status));
    const waiting = active.filter(card => WAITING_STATUSES.has(card.status));
    let latestDone: CardRow | null = null;
    let latestDoneAt = -Infinity;
    for (const card of inFolder) {
      if (card.status !== "done") continue;
      const time = completedTimestamp(card);
      if (time > latestDoneAt) {
        latestDone = card;
        latestDoneAt = time;
      }
    }
    if (inProgress.length === 0 && waiting.length === 0 && latestDone === null) continue;
    folderSummaries.push({
      folderId: folder.id,
      folderName: folder.name,
      inProgress,
      waiting,
      latestDone,
    });
  }
  return { incidents, ask, accept, blocked, folders: folderSummaries };
}

export function classifyFolderCards(
  cards: readonly CardRow[],
  nodeConnectivity: SessionNodeConnectivity,
): FolderCardClassification {
  const classification: FolderCardClassification = {
    incidents: [],
    ask: [],
    accept: [],
    blocked: [],
    work: [],
  };
  for (const card of cards) {
    if (card.archived || card.status === "done" || card.status === "cancelled") continue;
    classification[classifyActiveCard(card, nodeConnectivity)].push(card);
  }
  return classification;
}
