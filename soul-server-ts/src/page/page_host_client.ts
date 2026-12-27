import type {
  BacklinkDto,
  BlockDto,
  BlockOperationDto,
  PageActorKind,
  PageDto,
  PageLinkKind
} from "@soulstream/page-model";
import type { Logger } from "pino";

import { PersistenceHostTransport } from "../control_plane/persistence_host_transport.js";
import { postOrchHostOperation } from "../control_plane/persistence_host_clients.js";
import type { OrchProxyConfig } from "../mcp/runtime.js";

export interface PageYjsHostClientConfig {
  orch: OrchProxyConfig;
  logger: Logger;
}

export interface PageMutationResult {
  page: PageDto;
  blocks: BlockDto[];
  temp_id_mapping: Record<string, string>;
  operation: BlockOperationDto;
  idempotent?: boolean;
}

export class PageYjsHostClientError extends Error {
  constructor(
    readonly code: string | null,
    readonly status: number,
    message: string,
    readonly details: Record<string, unknown>,
  ) {
    super(message);
    this.name = "PageYjsHostClientError";
  }
}

export type PageLink = { page_id: string; block_id: string };
export type PersonalPageRead = PageLink & {
  node_id: string; root: string; titles?: string; mode: "full" | "index" | "titles";
};

export class PageYjsHostClient {
  private readonly transport: PersistenceHostTransport;

  constructor(private readonly config: PageYjsHostClientConfig) {
    this.transport = new PersistenceHostTransport(config);
  }

  readPageLinks(session: string, links: PageLink[], deliveryIds?: readonly string[]): Promise<PersonalPageRead[]> {
    return this.request("read-context-links", { context_session_id: session, links, delivery_ids: deliveryIds });
  }

  async getPage(pageId: string, includeBlocks: boolean, contextSessionId?: string): Promise<{ page: PageDto; blocks?: BlockDto[] }> {
    return await this.request(contextSessionId === undefined ? "get-page" : "get-context-page", {
      page_id: pageId,
      include_blocks: includeBlocks,
      context_session_id: contextSessionId,
    });
  }

  async getBacklinks(input: {
    pageId: string;
    kinds: readonly PageLinkKind[];
    cursor?: string;
    includeSelf?: boolean;
    contextSessionId?: string;
    limit: number;
  }): Promise<{ items: BacklinkDto[]; next_cursor: string | null }> {
    return await this.request(input.contextSessionId === undefined ? "get-backlinks" : "get-context-backlinks", {
      page_id: input.pageId,
      kinds: input.kinds,
      context_session_id: input.contextSessionId,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      include_self: input.includeSelf ?? false,
      limit: input.limit,
    });
  }

  async batchPageOperations(input: Record<string, unknown> & {
    actor_kind?: PageActorKind;
    actor_session_id: string | null;
    idempotency_key: string;
  }): Promise<PageMutationResult> {
    return await this.request("batch-page-operations", {
      ...input,
      actor_kind: input.actor_kind ?? "agent",
    });
  }

  private request<T>(operation: string, body: unknown): Promise<T> {
    return postOrchHostOperation(
      this.transport,
      this.config.logger,
      { path: `/api/page-yjs/host/${encodeURIComponent(operation)}`, label: "page Yjs", operation, body },
      (detail, status, message) => new PageYjsHostClientError(detail.code, status, message, detail.details),
    );
  }
}
