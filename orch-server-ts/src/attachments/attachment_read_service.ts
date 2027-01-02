import path from "node:path";
import { readAttachmentPoster } from "./attachment_poster_read.js";
import type { AttachmentPosterService } from "./attachment_poster_service.js";

import type {
  AttachmentDescriptor,
  AttachmentReadContext,
  AttachmentScope,
} from "@soulstream/wire-schema/attachments";
import {
  effectiveContentType,
  contentDispositionFilename,
  effectiveMediaContentType,
  etagMatches,
  lastModifiedNotNewerThan,
  normalizedMimeType,
  parseSingleRange,
  previewInfo,
  responseHeaders,
  safeHeader,
} from "./attachment_read_http.js";
import {
  cancelAttachmentBody,
  failAttachmentStorageResponse,
  openAttachmentWithRetry,
  validAttachmentFull,
  validAttachmentRange,
  type AttachmentStorageLogger,
  type AttachmentStorageRetryWait,
} from "./attachment_storage_retry.js";
import { normalizeEmailText } from "../http/input_helpers.js";

export type AttachmentReadActor =
  | { readonly kind: "user"; readonly email: string }
  | {
    readonly kind: "agent";
    readonly trustedCallerSessionId: string;
    readonly ownerEmail: string;
  };

export type AttachmentAssetRow = {
  readonly id: string;
  readonly storageKey: string;
  readonly storagePurpose: string;
  readonly storageEndpoint: string | null;
  readonly storageBucket: string | null;
  readonly ownerKind: string | null;
  readonly ownerKey: string | null;
  readonly registrationScope: unknown;
  readonly sourceSessionId: string | null;
  readonly originalName: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationSeconds?: number | null;
  readonly checksumSha256: string | null;
  readonly uploadStatus: "pending" | "committed";
};

export type AttachmentLegacyAliasRow = {
  readonly assetId: string | null;
  readonly availability: "resolved" | "missing";
};

export type AttachmentScopeEvidence = {
  readonly scope: AttachmentScope;
  readonly folderId: string | null;
  readonly hasStoredRef: boolean;
};

export type AttachmentReadRepository = {
  readonly getAsset: (id: string) => Promise<AttachmentAssetRow | null>;
  readonly getLegacyAlias: (
    nodeId: string,
    normalizedPath: string,
  ) => Promise<AttachmentLegacyAliasRow | null>;
  readonly getSqlScopeEvidence: (
    scope: Exclude<AttachmentScope, { type: "page" }>,
    attachmentId: string,
  ) => Promise<AttachmentScopeEvidence | null>;
  readonly listLegacyCandidateScopes: (
    asset: AttachmentAssetRow,
  ) => Promise<readonly AttachmentScope[]>;
};

export type AttachmentReadObjectStorage = {
  readonly createPresignedGetUrl?: (input: { readonly storageKey: string; readonly expiresSeconds: number; readonly responseContentType?: string; readonly responseContentDisposition?: string }) => Promise<string> | string;
  readonly putObject?: (input: { readonly storageKey: string; readonly mimeType: string; readonly byteSize: number; readonly checksumSha256: string; readonly body: Uint8Array }) => Promise<void>;
  readonly openObject: (input: {
    readonly storageKey: string;
    readonly method?: "GET" | "HEAD";
    readonly range?: string;
    readonly signal?: AbortSignal;
  }) => Promise<Response>;
};

export type AttachmentReadStorageBinding = {
  readonly storage: AttachmentReadObjectStorage;
  readonly identity: string;
  readonly location: { readonly endpoint: string; readonly bucket: string };
};

export type AttachmentReadAccess = {
  readonly requireScope: (
    actor: AttachmentReadActor,
    scope: AttachmentScope,
    evidence: AttachmentScopeEvidence,
  ) => Promise<void>;
};

export type ReadPageAttachmentEvidence = (
  pageId: string,
  attachmentId: string,
) => Promise<AttachmentScopeEvidence | null>;

export type AttachmentMetadataResponse = {
  readonly descriptor: AttachmentDescriptor;
  readonly upload_status: "pending" | "committed";
};

type AttachmentContentInput = {
  readonly method: "GET" | "HEAD";
  readonly range?: string;
  readonly signal?: AbortSignal;
  readonly download?: boolean;
  readonly ifNoneMatch?: string;
  readonly ifModifiedSince?: string;
  readonly variant?: "poster";
};

type AttachmentSignedRead = (actor: AttachmentReadActor, id: string, context: AttachmentReadContext) => Promise<{ url: string; expires_at: string } | null>;

export type AttachmentReadService = {
  readonly download: AttachmentSignedRead;
  readonly playback: AttachmentSignedRead;
  readonly metadata: (
    actor: AttachmentReadActor,
    id: string,
    context: AttachmentReadContext,
  ) => Promise<AttachmentMetadataResponse>;
  readonly content: (
    actor: AttachmentReadActor,
    id: string,
    context: AttachmentReadContext,
    input: AttachmentContentInput,
  ) => Promise<Response>;
  readonly legacy: (
    resolveActor: () => Promise<AttachmentReadActor>,
    nodeId: string,
    normalizedPath: string,
    context: AttachmentReadContext | undefined,
    input: AttachmentContentInput,
  ) => Promise<{ readonly kind: "unresolved" } | { readonly kind: "response"; readonly response: Response }>;
};

export class AttachmentReadError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly headers?: Readonly<Record<string, string>>;

  constructor(
    code: string,
    message: string,
    statusCode: number,
    headers?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = "AttachmentReadError";
    this.code = code;
    this.statusCode = statusCode;
    this.headers = headers;
  }
}

export type CreateAttachmentReadServiceOptions = {
  readonly repository: AttachmentReadRepository;
  readonly posterService?: AttachmentPosterService;
  readonly access: AttachmentReadAccess;
  readonly resolveReadStorage: () => Promise<AttachmentReadStorageBinding | null>;
  readonly readPageAttachmentEvidence: ReadPageAttachmentEvidence;
  readonly logger?: AttachmentStorageLogger;
  readonly retryWait?: AttachmentStorageRetryWait;
};

const PLAYBACK_TTL_SECONDS = 3600;
const PLAYBACK_REUSE_REMAINING_SECONDS = 600;

export function createAttachmentReadService(
  options: CreateAttachmentReadServiceOptions,
): AttachmentReadService {
  const lastModifiedByAttachment = new Map<string, string>();
  const playbackByAttachment = new Map<string, { readonly url: string; readonly expiresAtMs: number }>();

  const rememberLastModified = (id: string, response: Response): string | null => {
    const value = safeHeader(response.headers.get("last-modified"));
    if (value !== null) lastModifiedByAttachment.set(id, value);
    return value ?? lastModifiedByAttachment.get(id) ?? null;
  };

  const downloadByAttachment = new Map<string, { readonly url: string; readonly expiresAtMs: number }>();
  const signedRead = (download: boolean): AttachmentSignedRead => async (actor, id, context) => {
    const cache = download ? downloadByAttachment : playbackByAttachment;
    const asset = await getReadableAttachment(options.repository, id);
    await authorize(options, actor, asset, context);
    if (asset.uploadStatus !== "committed") throw notCommittedError();
    const contentType = download ? effectiveContentType(asset) : effectiveMediaContentType(asset);
    if (contentType === null) throw new AttachmentReadError("ATTACHMENT_NOT_MEDIA", "Attachment is not playable media", 415);
    const now = Date.now();
    const cached = cache.get(id);
    if (cached !== undefined && cached.expiresAtMs - now >= PLAYBACK_REUSE_REMAINING_SECONDS * 1000) {
      return { url: cached.url, expires_at: new Date(cached.expiresAtMs).toISOString() };
    }
    const binding = await readAssetBinding(options.resolveReadStorage, asset);
    if (!binding.storage.createPresignedGetUrl) return null;
    const expiresAtMs = now + PLAYBACK_TTL_SECONDS * 1000;
    const url = await binding.storage.createPresignedGetUrl({
      storageKey: asset.storageKey, expiresSeconds: PLAYBACK_TTL_SECONDS, responseContentType: contentType,
      responseContentDisposition: download ? "attachment; " + contentDispositionFilename(asset.originalName) : "inline",
    });
    cache.set(id, { url, expiresAtMs });
    return { url, expires_at: new Date(expiresAtMs).toISOString() };
  };

  return {
    playback: signedRead(false),
    download: signedRead(true),
    async metadata(actor, id, context) {
      const asset = await getReadableAttachment(options.repository, id);
      await authorize(options, actor, asset, context);
      if (asset.uploadStatus === "pending" && context.type !== "owner") {
        throw notCommittedError();
      }
      return projectMetadata(asset);
    },
    async content(actor, id, context, input) {
      const asset = await getReadableAttachment(options.repository, id);
      await authorize(options, actor, asset, context);
      if (asset.uploadStatus !== "committed") throw notCommittedError();

      if (input.variant === "poster") {
        if (!asset.mimeType.toLowerCase().startsWith("video/")) throw new AttachmentReadError("ATTACHMENT_POSTER_NOT_FOUND", "Attachment poster not found", 404);
        const binding = await readBinding(options.resolveReadStorage);
        if (asset.storageEndpoint !== binding.location.endpoint || asset.storageBucket !== binding.location.bucket) throw storageReadError();
        const response = await readAttachmentPoster(asset, binding.storage, options.posterService, input);
        if (response === null) throw new AttachmentReadError("ATTACHMENT_POSTER_NOT_FOUND", "Attachment poster not found", 404);
        return response;
      }
      const checksumEtag = asset.checksumSha256 === null ? null : `"${asset.checksumSha256}"`;
      const conditional = input.range === undefined && input.download !== true;
      const readContext = {
        attachmentId: id,
        operation: input.method === "HEAD" ? "head" as const : "get" as const,
        logger: options.logger,
        signal: input.signal,
        retryWait: options.retryWait,
      };
      if (conditional && checksumEtag !== null && etagMatches(input.ifNoneMatch, checksumEtag)) {
        let lastModified = lastModifiedByAttachment.get(id) ?? null;
        if (lastModified === null) {
          try {
            const binding = await readAssetBinding(options.resolveReadStorage, asset);
            const opened = await openAttachmentWithRetry(() => binding.storage.openObject({
              storageKey: asset.storageKey,
              method: "HEAD",
              ...(input.signal === undefined ? {} : { signal: input.signal }),
            }), readContext);
            lastModified = rememberLastModified(id, opened.response);
            await cancelAttachmentBody(opened.response);
          } catch {
            lastModified = lastModifiedByAttachment.get(id) ?? null;
          }
        }
        return new Response(null, {
          status: 304,
          headers: {
            ETag: checksumEtag,
            ...(lastModified === null ? {} : { "Last-Modified": lastModified }),
          },
        });
      }
      const cachedLastModified = lastModifiedByAttachment.get(id) ?? null;
      if (
        conditional && checksumEtag !== null && input.ifNoneMatch === undefined
        && lastModifiedNotNewerThan(input.ifModifiedSince, cachedLastModified)
      ) {
        return new Response(null, {
          status: 304,
          headers: { ETag: checksumEtag, "Last-Modified": cachedLastModified! },
        });
      }
      const range = input.method === "GET" && input.range !== undefined
        ? parseSingleRange(input.range, asset.byteSize)
        : undefined;
      if (range === null) throw rangeError(asset.byteSize);
      const binding = await readAssetBinding(options.resolveReadStorage, asset);

      let opened: Awaited<ReturnType<typeof openAttachmentWithRetry>>;
      try {
        opened = await openAttachmentWithRetry(() => binding.storage.openObject({
          storageKey: asset.storageKey,
          method: input.method,
          ...(range === undefined ? {} : { range: range.header }),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        }), readContext);
      } catch {
        throw storageReadError();
      }
      const { response: upstream, attempt, startedAt } = opened;

      if (upstream.status === 404) {
        await cancelAttachmentBody(upstream);
        throw new AttachmentReadError(
          "ATTACHMENT_OBJECT_NOT_FOUND",
          "Attachment object not found",
          404,
        );
      }
      if (input.method === "HEAD") {
        if (upstream.status !== 200) {
          await failAttachmentStorageResponse(readContext, attempt, startedAt, upstream, "unexpected_head_status");
          throw storageReadError();
        }
        const lastModified = rememberLastModified(id, upstream);
        await cancelAttachmentBody(upstream);
        return new Response(null, {
          status: 200,
          headers: responseHeaders(asset, input.download === true, {
            contentLength: asset.byteSize,
            etag: checksumEtag ?? safeHeader(upstream.headers.get("etag")),
            lastModified,
          }),
        });
      }

      if (range !== undefined) {
        const expectedContentRange = `bytes ${range.start}-${range.end}/${asset.byteSize}`;
        if (!validAttachmentRange(upstream, expectedContentRange, range.length)) {
          await failAttachmentStorageResponse(readContext, attempt, startedAt, upstream, "invalid_range_response");
          throw storageReadError();
        }
        const lastModified = rememberLastModified(id, upstream);
        return new Response(upstream.body, {
          status: 206,
          headers: responseHeaders(asset, input.download === true, {
            contentLength: range.length,
            contentRange: expectedContentRange,
            etag: checksumEtag ?? safeHeader(upstream.headers.get("etag")),
            lastModified,
          }),
        });
      }

      if (!validAttachmentFull(upstream, asset.byteSize)) {
        await failAttachmentStorageResponse(readContext, attempt, startedAt, upstream, "invalid_full_response");
        throw storageReadError();
      }
      const storageEtag = safeHeader(upstream.headers.get("etag"));
      const fullEtag = checksumEtag ?? storageEtag;
      const lastModified = rememberLastModified(id, upstream);
      const notModified = conditional && (
        input.ifNoneMatch !== undefined
          ? fullEtag !== null && etagMatches(input.ifNoneMatch, fullEtag)
          : lastModifiedNotNewerThan(input.ifModifiedSince, lastModified)
      );
      if (notModified) {
        await cancelAttachmentBody(upstream);
        return new Response(null, {
          status: 304,
          headers: {
            ...(fullEtag === null ? {} : { ETag: fullEtag }),
            ...(lastModified === null ? {} : { "Last-Modified": lastModified }),
          },
        });
      }
      return new Response(upstream.body, {
        status: 200,
        headers: responseHeaders(asset, input.download === true, {
          contentLength: asset.byteSize,
          etag: fullEtag,
          lastModified,
        }),
      });
    },
    async legacy(resolveActor, nodeId, normalizedPath, context, input) {
      const alias = await options.repository.getLegacyAlias(nodeId, normalizedPath);
      if (alias === null) return { kind: "unresolved" };
      const actor = await resolveActor();
      if (alias.availability === "missing" || alias.assetId === null) {
        throw new AttachmentReadError(
          "ATTACHMENT_SOURCE_MISSING",
          "Attachment source is missing",
          404,
        );
      }
      const resolvedContext = context ?? { type: "owner" as const };
      const asset = await getReadableAttachment(options.repository, alias.assetId);
      const allowedContext = context === undefined
        ? await authorizeWithoutContext(options, actor, asset)
        : resolvedContext;
      if (asset.uploadStatus !== "committed") throw notCommittedError();
      return {
        kind: "response",
        response: await this.content(actor, alias.assetId, allowedContext, input),
      };
    },
  };
}

export function normalizeAttachmentLegacyPath(value: string): string {
  return path.posix.normalize(value.replace(/\\/g, "/"));
}

export function attachmentReadContext(
  type: string | undefined,
  id: string | undefined,
): AttachmentReadContext {
  if (type === undefined && id === undefined) return { type: "owner" };
  if (type === "owner" && id === undefined) return { type: "owner" };
  if (id === undefined || id.length === 0) throw invalidContextError();
  if (type === "session" || type === "card" || type === "page" || type === "board_item") {
    return { type, id };
  }
  throw invalidContextError();
}

export function attachmentReadContextFromOptionalQuery(
  type: string | undefined,
  id: string | undefined,
): AttachmentReadContext | undefined {
  if (type === undefined && id === undefined) return undefined;
  return attachmentReadContext(type, id);
}

async function getReadableAttachment(
  repository: AttachmentReadRepository,
  id: string,
): Promise<AttachmentAssetRow> {
  const asset = await repository.getAsset(id);
  if (asset === null || asset.storagePurpose !== "attachment") {
    throw new AttachmentReadError("ATTACHMENT_NOT_FOUND", "Attachment not found", 404);
  }
  if (!Number.isSafeInteger(asset.byteSize) || asset.byteSize < 0) {
    throw new AttachmentReadError("ATTACHMENT_INVALID_METADATA", "Attachment metadata is invalid", 500);
  }
  return asset;
}

async function authorize(
  options: CreateAttachmentReadServiceOptions,
  actor: AttachmentReadActor,
  asset: AttachmentAssetRow,
  context: AttachmentReadContext,
): Promise<void> {
  if (context.type === "owner") {
    if (!isOwner(actor, asset)) throw accessDeniedError();
    return;
  }
  const evidence = await scopeEvidence(options, context, asset.id);
  if (evidence === null) throw new AttachmentReadError("ATTACHMENT_SCOPE_NOT_FOUND", "Attachment scope not found", 404);
  await options.access.requireScope(actor, context, evidence);
  if (!evidence.hasStoredRef) throw accessDeniedError();
}

async function authorizeWithoutContext(
  options: CreateAttachmentReadServiceOptions,
  actor: AttachmentReadActor,
  asset: AttachmentAssetRow,
): Promise<AttachmentReadContext> {
  if (isOwner(actor, asset)) return { type: "owner" };
  for (const scope of await options.repository.listLegacyCandidateScopes(asset)) {
    const evidence = await scopeEvidence(options, scope, asset.id);
    if (evidence === null || !evidence.hasStoredRef) continue;
    try {
      await options.access.requireScope(actor, scope, evidence);
      return scope;
    } catch (error) {
      if (statusCode(error) !== 403) throw error;
    }
  }
  throw accessDeniedError();
}

async function scopeEvidence(
  options: CreateAttachmentReadServiceOptions,
  scope: AttachmentScope,
  attachmentId: string,
): Promise<AttachmentScopeEvidence | null> {
  if (scope.type === "page") {
    try {
      return await options.readPageAttachmentEvidence(scope.id, attachmentId);
    } catch (error) {
      if (error instanceof Error && error.message === `page not found: ${scope.id}`) return null;
      throw new AttachmentReadError("ATTACHMENT_SCOPE_UNAVAILABLE", "Attachment scope is unavailable", 503);
    }
  }
  return await options.repository.getSqlScopeEvidence(scope, attachmentId);
}

function isOwner(actor: AttachmentReadActor, asset: AttachmentAssetRow): boolean {
  if (actor.kind === "user") {
    return asset.ownerKind === "user_email" && asset.ownerKey !== null &&
      normalizeEmailText(asset.ownerKey) === normalizeEmailText(actor.email);
  }
  return asset.ownerKind === "agent_session" &&
    asset.ownerKey === actor.trustedCallerSessionId &&
    actor.trustedCallerSessionId.trim().length > 0 &&
    normalizeEmailText(actor.ownerEmail).length > 0;
}

export function projectAttachmentDescriptor(asset: AttachmentAssetRow): AttachmentDescriptor {
  const mimeType = normalizedMimeType(asset.mimeType);
  const preview = previewInfo(mimeType);
  return {
    attachment_id: asset.id,
    name: asset.originalName,
    mime_type: asset.mimeType,
    byte_size: asset.byteSize,
    checksum_sha256: asset.checksumSha256,
    width: asset.width,
    height: asset.height,
    preview_kind: preview.kind,
    preview_mime_type: preview.mimeType,
  };
}

function projectMetadata(asset: AttachmentAssetRow): AttachmentMetadataResponse {
  return {
    descriptor: projectAttachmentDescriptor(asset),
    upload_status: asset.uploadStatus,
  };
}

async function readAssetBinding(resolve: CreateAttachmentReadServiceOptions["resolveReadStorage"], asset: AttachmentAssetRow): Promise<AttachmentReadStorageBinding> {
  const binding = await readBinding(resolve);
  if (asset.storageEndpoint === null || asset.storageBucket === null || asset.storageEndpoint !== binding.location.endpoint || asset.storageBucket !== binding.location.bucket) {
    throw new AttachmentReadError("ATTACHMENT_STORAGE_UNAVAILABLE", "Attachment storage is unavailable", 503);
  }
  return binding;
}

async function readBinding(
  resolve: CreateAttachmentReadServiceOptions["resolveReadStorage"],
): Promise<AttachmentReadStorageBinding> {
  try {
    const binding = await resolve();
    if (
      binding !== null && binding.location.endpoint.length > 0 &&
      binding.location.bucket.length > 0
    ) return binding;
  } catch {
    // Settings failures are intentionally reduced to a non-sensitive status.
  }
  throw new AttachmentReadError(
    "ATTACHMENT_STORAGE_UNAVAILABLE",
    "Attachment storage is unavailable",
    503,
  );
}

function accessDeniedError(): AttachmentReadError {
  return new AttachmentReadError("ATTACHMENT_ACCESS_DENIED", "Attachment access denied", 403);
}

function invalidContextError(): AttachmentReadError {
  return new AttachmentReadError("ATTACHMENT_INVALID_CONTEXT", "Invalid attachment context", 400);
}

function notCommittedError(): AttachmentReadError {
  return new AttachmentReadError("ATTACHMENT_NOT_COMMITTED", "Attachment upload is not committed", 409);
}

function rangeError(size: number): AttachmentReadError {
  return new AttachmentReadError(
    "ATTACHMENT_RANGE_NOT_SATISFIABLE",
    "Requested range is not satisfiable",
    416,
    { "Content-Range": `bytes */${size}` },
  );
}

function storageReadError(): AttachmentReadError {
  return new AttachmentReadError(
    "ATTACHMENT_STORAGE_READ_FAILED",
    "Attachment storage read failed",
    502,
  );
}

export function statusCode(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "statusCode" in error &&
    typeof error.statusCode === "number" ? error.statusCode : undefined;
}

export function attachmentScopeFromRegistrationScope(value: unknown): AttachmentScope | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    (record.type === "session" || record.type === "card" || record.type === "page" || record.type === "board_item") &&
    typeof record.id === "string" && record.id.length > 0
  ) return { type: record.type, id: record.id };
  return null;
}
