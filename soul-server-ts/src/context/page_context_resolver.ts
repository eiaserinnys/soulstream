import type { Logger } from "pino";
import {
  compareLexicographically,
  comparePositionKeys,
} from "@soulstream/fractional-position";
import type { BlockDto } from "@soulstream/page-model";
import type { ContextItem } from "@soulstream/wire-schema";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { PageYjsHostClientError } from "../page/page_host_client.js";
import type { Task } from "../task/task_models.js";
import { renderPersonalPageLink } from "./compiler/render_modes.js";
import { formatAtomContext, type AtomFetchConfig } from "./atom_context.js";
import type { ContextManifest } from "./compiler/index.js";
import {
  selectNearestPageContextCandidates,
  type AtomRefPageContextCandidate,
  type PageContextAssembler,
  type PageContextCandidate,
  type PageContextTraversalFailure,
} from "./page_context_assembler.js";
import { compilePageAtomCandidates } from "./page_context_atom_compiler.js";
import type {
  PageContextAnchor,
  PageContextPage,
  PageContextRepository,
} from "./page_context_repository.js";

/** Neutral result used until a session has a durable page anchor. */
export interface NoPageAnchorContext {
  kind: "no-page-anchor";
}

export interface ResolvedPageContext {
  kind: "page-context";
  contextItem: ContextItem;
  contextManifest: ContextManifest;
  atomNodeIds: string[];
}

export type PageContextResolution = NoPageAnchorContext | ResolvedPageContext;

export interface PageContextResolveOptions {
  guidanceOnly?: boolean;
  pageIds?: readonly string[];
  deliveryIds?: readonly string[];
  excludedAtomNodeIds?: readonly string[];
}

export const PAGE_CONTEXT_SOURCES_KEY = "page_context_sources";

/** Boundary for resolving page-owned context before the first engine turn. */
export interface PageContextResolver {
  resolve(
    task: Task,
    agent: AgentProfile,
    atomConfig?: AtomFetchConfig,
    options?: PageContextResolveOptions,
  ): Promise<PageContextResolution>;
}

export class NoPageAnchorContextResolver implements PageContextResolver {
  async resolve(
    _task: Task,
    _agent: AgentProfile,
    _atomConfig?: AtomFetchConfig,
    _options?: PageContextResolveOptions,
  ): Promise<NoPageAnchorContext> {
    return { kind: "no-page-anchor" };
  }
}

export const NO_PAGE_ANCHOR_CONTEXT_RESOLVER: PageContextResolver =
  new NoPageAnchorContextResolver();

export class AncestorPageContextResolver implements PageContextResolver {
  constructor(
    private readonly repository: PageContextRepository,
    private readonly assembler: PageContextAssembler,
    private readonly logger: Pick<Logger, "warn">,
    private readonly maxPages = 64,
  ) {}

  async resolve(
    task: Task,
    _agent: AgentProfile,
    atomConfig?: AtomFetchConfig,
    options: PageContextResolveOptions = {},
  ): Promise<PageContextResolution> {
    const anchorLookup = this.lookupAnchor(task);
    const candidates: PageContextCandidate[] = [];
    const failures: PageContextTraversalFailure[] = [];
    const sourcePageIds = pageContextSourceIds(options.pageIds, task.contextItems);
    const readsBesideAnchor = new Map(
      sourcePageIds
        .slice(Math.max(0, sourcePageIds.length - this.maxPages + 1))
        .map((pageId) => [pageId, settle(this.repository.getPage(pageId, task.agentSessionId))]),
    );
    const anchor = await anchorLookup;
    if (!anchor && sourcePageIds.length === 0) return { kind: "no-page-anchor" };
    const explicitPageLimit = Math.max(0, this.maxPages - (anchor ? 1 : 0));
    const explicitPageIds = explicitPageLimit > 0
      ? sourcePageIds.slice(-explicitPageLimit)
      : [];
    const explicitReads = await Promise.all(explicitPageIds.map((pageId) => (
      readsBesideAnchor.get(pageId) ?? settle(this.repository.getPage(pageId, task.agentSessionId))
    )));
    if (explicitReads.some(needsOrchestratorUpgrade)) {
      this.logger.warn({ sessionId: task.agentSessionId }, "Page context skipped until the orchestrator supports session-scoped reads");
      return { kind: "no-page-anchor" };
    }
    collectExplicitPageContexts(
      explicitPageIds,
      explicitReads,
      candidates,
      failures,
      this.logger,
    );
    const visited = new Set<string>();
    const queue: QueueEntry[] = anchor ? [{ ...anchor, distance: 0 }] : [];
    const traversalLimit = Math.max(anchor ? 1 : 0, this.maxPages - explicitPageIds.length);
    let truncated = false;
    let budgetExhausted = false;
    while (queue.length > 0 && !budgetExhausted) {
      const distance = queue[0]!.distance;
      const level: Array<{ pageId: string; entries: QueueEntry[] }> = [];
      while (queue[0]?.distance === distance) {
        const first = queue.shift()!;
        const entries = takeEquivalentEntries(first, queue);
        if (visited.has(first.pageId)) continue;
        if (visited.size >= traversalLimit) {
          truncated = true;
          budgetExhausted = true;
          break;
        }
        visited.add(first.pageId);
        level.push({ pageId: first.pageId, entries });
      }
      const reads = await Promise.all(level.map(async (node) => {
        const [pageRead, parentsRead] = await Promise.all([
          settle(this.repository.getPage(node.pageId, task.agentSessionId)),
          settle(this.repository.listMountParents(node.pageId, task.agentSessionId)),
        ]);
        return { ...node, pageRead, parentsRead };
      }));
      for (const { pageId, entries, pageRead, parentsRead } of reads) {
        if (needsOrchestratorUpgrade(pageRead) || needsOrchestratorUpgrade(parentsRead)) {
          this.logger.warn({ sessionId: task.agentSessionId }, "Page context skipped until the orchestrator supports session-scoped reads");
          return { kind: "no-page-anchor" };
        }
        try {
          const page = unwrap(pageRead);
          const byId = new Map(page.blocks.map((block) => [block.id, block]));
          const entry = selectCanonicalEntry(entries, byId, pageId, failures);
          if (entry) {
            collectPhysicalAncestors(
              byId,
              entry.parent_id,
              distance + 1,
              candidates,
              failures,
            );
          }
        } catch (err) {
          failures.push(failure("page", pageId, err));
          this.logger.warn({ err, pageId }, "page context page read failed");
          if (options.guidanceOnly) continue;
        }
        try {
          const parents = unwrap(parentsRead);
          truncated ||= parents.truncated;
          for (const parent of [...parents.items].sort(compareParents)) {
            queue.push({ ...parent, distance: distance + 1 });
          }
        } catch (err) {
          failures.push(failure("mounts", pageId, err));
          this.logger.warn({ err, pageId }, "page context mount lookup failed");
        }
      }
    }
    const excludedAtomNodeIds = new Set(options.excludedAtomNodeIds ?? []);
    // Filter before deduplication and compilation so page refs cannot suppress configured Atom nodes.
    const eligibleCandidates = candidates.filter(candidate => candidate.category === "atom_ref"
      ? !excludedAtomNodeIds.has(candidate.nodeId)
      : !options.guidanceOnly || candidate.category === "guidance");
    const selected = selectNearestPageContextCandidates(eligibleCandidates)
      .filter((candidate): candidate is AtomRefPageContextCandidate => candidate.category === "atom_ref");
    let enrichedCandidates: PageContextCandidate[];
    if (options.guidanceOnly) {
      enrichedCandidates = eligibleCandidates.filter(candidate => candidate.category === "guidance");
      if (selected.length && this.repository.readPageLinks) {
        try {
          const reads = await this.repository.readPageLinks(task.agentSessionId,
            selected.map(ref => ({ page_id: ref.pageId, block_id: ref.blockId })), options.deliveryIds);
          for (const ref of selected) {
            const read = reads.find(r => r.page_id === ref.pageId && r.block_id === ref.blockId && r.node_id === ref.nodeId);
            if (!read) continue;
            const text = renderPersonalPageLink(read.root, read.mode, read.titles);
            if (text) enrichedCandidates.push({ ...ref, personal: true, compiledText: formatAtomContext(text) });
          }
        } catch {
          // Older hosts and unavailable personal reads must leave guidance intact.
        }
      }
      if (!enrichedCandidates.length) return { kind: "no-page-anchor" };
    } else {
      enrichedCandidates = await compilePageAtomCandidates(eligibleCandidates, atomConfig, this.logger);
    }
    const atomNodeIds = options.guidanceOnly ? [] : selected.map(candidate => candidate.nodeId);
    const assembly = this.assembler.assembleDetailed(options.guidanceOnly ? null : anchor, {
      candidates: enrichedCandidates,
      visitedPages: options.guidanceOnly
        ? new Set(enrichedCandidates.map(candidate => candidate.pageId)).size
        : new Set([...visited, ...explicitPageIds]).size,
      failures: options.guidanceOnly ? [] : failures,
      truncated: !options.guidanceOnly && truncated,
    });
    return {
      kind: "page-context",
      contextItem: assembly.contextItem,
      contextManifest: assembly.contextManifest,
      atomNodeIds,
    };
  }

  private async lookupAnchor(task: Task): Promise<PageContextAnchor | null> {
    try {
      return await this.repository.getAnchor(task.agentSessionId);
    } catch (err) {
      this.logger.warn({ err, sessionId: task.agentSessionId }, "page context anchor lookup failed");
      return null;
    }
  }
}

export function isPageContextSourcesItem(item: ContextItem): boolean {
  return item.key === PAGE_CONTEXT_SOURCES_KEY;
}

function pageContextSourceIds(
  derivedPageIds: readonly string[] | undefined,
  items: ContextItem[] | undefined,
): string[] {
  const marker = items?.find(isPageContextSourcesItem);
  const markerPages = marker && isRecord(marker.content) && Array.isArray(marker.content.pages)
    ? marker.content.pages
    : [];
  const seen = new Set<string>();
  return [...(derivedPageIds ?? []), ...markerPages].flatMap((entry) => {
    if (typeof entry === "string") {
      const pageId = entry.trim();
      if (!pageId || seen.has(pageId)) return [];
      seen.add(pageId);
      return [pageId];
    }
    if (!isRecord(entry)) return [];
    const pageId = typeof entry.page_id === "string" ? entry.page_id.trim() : "";
    if (!pageId || seen.has(pageId)) return [];
    seen.add(pageId);
    return [pageId];
  });
}

function needsOrchestratorUpgrade(result: PromiseSettledResult<unknown>): boolean {
  return result.status === "rejected" && result.reason instanceof PageYjsHostClientError &&
    result.reason.code === "PAGE_YJS_HOST_OPERATION_NOT_FOUND";
}

async function settle<T>(work: Promise<T>): Promise<PromiseSettledResult<T>> {
  const [result] = await Promise.allSettled([work]);
  return result;
}

function unwrap<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

function collectExplicitPageContexts(
  pageIds: readonly string[],
  reads: ReadonlyArray<PromiseSettledResult<PageContextPage>>,
  output: PageContextCandidate[],
  failures: PageContextTraversalFailure[],
  logger: Pick<Logger, "warn">,
): void {
  for (const [index, pageId] of pageIds.entries()) {
    try {
      const page = unwrap(reads[index]!);
      const distance = pageIds.length - index;
      for (const block of page.blocks) {
        if (block.parent_id !== null) continue;
        const candidate = toCandidate(block, distance);
        if (candidate) output.push(candidate);
      }
    } catch (err) {
      failures.push(failure("page", pageId, err));
      logger.warn({ err, pageId }, "explicit page context read failed");
    }
  }
}

interface QueueEntry extends PageContextAnchor {
  distance: number;
}

function takeEquivalentEntries(first: QueueEntry, queue: QueueEntry[]): QueueEntry[] {
  const entries = [first];
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    const candidate = queue[index]!;
    if (candidate.pageId === first.pageId && candidate.distance === first.distance) {
      entries.push(candidate);
      queue.splice(index, 1);
    }
  }
  return entries;
}

function selectCanonicalEntry(
  entries: QueueEntry[],
  byId: Map<string, BlockDto>,
  pageId: string,
  failures: PageContextTraversalFailure[],
): BlockDto | null {
  const found = new Map<string, BlockDto>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.blockId)) continue;
    seen.add(entry.blockId);
    const block = byId.get(entry.blockId);
    if (block) {
      found.set(block.id, block);
    } else {
      failures.push(failure("block", pageId, new Error("entry block missing"), entry.blockId));
    }
  }
  return [...found.values()].sort(compareEntryBlocks)[0] ?? null;
}

function compareEntryBlocks(a: BlockDto, b: BlockDto): number {
  return comparePositionKeys(a.position_key, b.position_key)
    || compareLexicographically(a.id, b.id);
}

function collectPhysicalAncestors(
  byId: Map<string, BlockDto>,
  firstParentId: string | null,
  firstDistance: number,
  output: PageContextCandidate[],
  failures: PageContextTraversalFailure[],
): void {
  const seen = new Set<string>();
  let blockId = firstParentId;
  let distance = firstDistance;
  while (blockId) {
    if (seen.has(blockId)) {
      const block = byId.get(blockId);
      failures.push(failure("block", block?.page_id ?? "unknown", new Error("physical ancestor cycle"), blockId));
      break;
    }
    seen.add(blockId);
    const block = byId.get(blockId);
    if (!block) {
      failures.push(failure("block", "unknown", new Error("physical ancestor missing"), blockId));
      break;
    }
    const candidate = toCandidate(block, distance);
    if (candidate) output.push(candidate);
    blockId = block.parent_id;
    distance += 1;
  }
}

function toCandidate(
  block: BlockDto,
  distance: number,
): PageContextCandidate | null {
  if (block.block_type === "guidance") {
    if (block.properties.enabled !== true || block.text.length === 0) return null;
    const scope = typeof block.properties.scope === "string" && block.properties.scope.trim()
      ? block.properties.scope.trim()
      : block.id;
    return {
      category: "guidance",
      semanticKey: `guidance:${scope}`,
      pageId: block.page_id,
      blockId: block.id,
      positionKey: block.position_key,
      distance,
      text: block.text,
      scope,
    };
  }
  if (block.block_type === "session_defaults") {
    const scope = typeof block.properties.scope === "string"
      ? block.properties.scope.trim()
      : "";
    if (!scope) return null;
    const agentId = typeof block.properties.agentId === "string"
      ? block.properties.agentId.trim()
      : "";
    const nodeId = typeof block.properties.nodeId === "string"
      ? block.properties.nodeId.trim()
      : "";
    return {
      category: "session_defaults",
      semanticKey: `session_defaults:${scope}`,
      pageId: block.page_id,
      blockId: block.id,
      positionKey: block.position_key,
      distance,
      scope,
      ...(agentId ? { agentId } : {}),
      ...(nodeId ? { nodeId } : {}),
    };
  }
  if (block.block_type !== "atom_ref") return null;
  const instance = block.properties.instance;
  const rawNodeId = block.properties.nodeId;
  const nodeId = typeof rawNodeId === "string" ? rawNodeId.trim() : "";
  if (instance !== "atom" || !nodeId) {
    return null;
  }
  return {
    category: "atom_ref",
    semanticKey: `atom_ref:${nodeId}`,
    pageId: block.page_id,
    blockId: block.id,
    positionKey: block.position_key,
    distance,
    instance,
    nodeId,
    depth: normalizeAtomDepth(block.properties.depth),
    titlesOnly: block.properties.titlesOnly === true,
    ...normalizeAtomLimit(block.properties.limit),
    ...(typeof block.properties.mode === "string" ? { mode: block.properties.mode } : {}),
  };
}

function normalizeAtomDepth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 3;
  return Math.min(5, Math.max(1, Math.trunc(value)));
}

function normalizeAtomLimit(value: unknown): { limit?: number } {
  return Number.isInteger(value) && Number(value) > 0
    ? { limit: Number(value) }
    : {};
}

function failure(
  stage: PageContextTraversalFailure["stage"],
  pageId: string,
  err: unknown,
  blockId?: string,
): PageContextTraversalFailure {
  return {
    stage,
    pageId,
    ...(blockId ? { blockId } : {}),
    message: (err instanceof Error ? err.message : String(err)).slice(0, 500),
  };
}

function compareParents(a: PageContextAnchor, b: PageContextAnchor): number {
  return compareLexicographically(a.pageId, b.pageId)
    || compareLexicographically(a.blockId, b.blockId);
}
