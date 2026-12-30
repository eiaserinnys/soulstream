import type { AttachmentDescriptor } from "@soulstream/wire-schema/attachments";
import {
  cardQuestionOptionLabels,
  normalizeCardQuestionOptions,
  type CardQuestionAttachment,
} from "@soulstream/wire-schema/card-questions";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { projectAttachmentDescriptor, type AttachmentAssetRow } from "../attachments/attachment_read_service.js";
import {
  collectCardLegacyLocations,
  rewriteMarkdownLegacySourceUrls,
  type CardLegacyLocation,
} from "./card_attachment_legacy_refs.js";
import { attachmentRefIds, attachmentRefsOf, cardAttachmentIdLinks } from "./card_attachment_refs.js";
import type { RepositorySql } from "./control_plane/card_types.js";

export type CardEvidenceReadContext = { type: "card"; id: string };

export type CardAssetEvidenceView =
  | {
      type: "image" | "link";
      label: string;
      url: string;
      attachment_id: string;
      descriptor: AttachmentDescriptor;
      read_context: CardEvidenceReadContext;
      previewUrl: string | null;
      originalUrl: string;
      posterUrl: string | null;
      durationMs: number | null;
    }
  | {
      type: "image" | "link";
      label: string;
      url: "";
      attachment_id: string;
      read_context: CardEvidenceReadContext;
      availability: "missing" | "unavailable";
      previewUrl: null;
      originalUrl: "";
      posterUrl: null;
      durationMs: null;
    };

export type AssetProjectionRow = {
  id: string;
  original_name: string;
  mime_type: string;
  byte_size: number | string;
  width: number | null;
  height: number | null;
  duration_seconds: number | null;
  checksum_sha256: string | null;
  upload_status: string;
};
type LegacySourceBody = {
  rowIndex: number;
  field: "request" | "body";
  cardId: string;
  body: string;
  sourceIds: ReadonlySet<string>;
};
export type LegacyAliasProjection = { assetId: unknown; availability: unknown };

export function cardAttachmentUrls(
  cardId: string,
  id: string,
  descriptor: AttachmentDescriptor,
): { previewUrl: string | null; originalUrl: string } {
  const content = "/api/attachments/" + encodeURIComponent(id) + "/content?context_type=card&context_id=" + encodeURIComponent(cardId);
  return {
    previewUrl: descriptor.preview_kind === "image" ? content : null,
    originalUrl: content + "&download=true",
  };
}

export async function projectCardAttachmentRows<T extends Record<string, unknown>>(
  sql: RepositorySql,
  rows: readonly T[],
  cardId?: string,
  allowedOrigins: readonly string[] = [],
): Promise<T[]> {
  const ids = new Set<string>();

  rows.forEach(row => {
    const currentRefs = attachmentRefIds(attachmentRefsOf(row.attachment_refs));
    for (const item of Array.isArray(row.items) ? row.items : []) {
      for (const evidence of evidenceOf(item)) {
        if (isRecord(evidence) && typeof evidence.attachment_id === "string" && currentRefs.has(evidence.attachment_id))
          ids.add(evidence.attachment_id);
      }
    }
    for (const body of sourceBodies(row)) {
      if (body.format === "html") continue;
      for (const id of cardAttachmentIdLinks(body.text)) {
        if (currentRefs.has(id)) ids.add(id);
      }
    }
  });

  const assets = await loadAttachmentAssets(sql, ids);
  const projection = prepareCardAttachments(rows, assets, cardId, allowedOrigins);
  return projection.project(await readCardLegacyAliases(sql, projection.locations));
}

export function prepareCardAttachments<T extends Record<string, unknown>>(
  rows: readonly T[], assets: ReadonlyMap<string, AttachmentAssetRow>,
  cardId?: string, allowedOrigins: readonly string[] = [],
) {
  const cardIds = rows.map(row => cardId ?? stringValue(row.card_id) ?? stringValue(row.id));
  const refs = rows.map(row => attachmentRefIds(attachmentRefsOf(row.attachment_refs)));

  const projectedRows: Array<Record<string, unknown>> = rows.map((row) => ({ ...row }));
  const legacySources: LegacySourceBody[] = [];
  rows.forEach((row, index) => {
    const currentCardId = cardIds[index];
    if (!currentCardId) return;
    const projected = projectedRows[index]!;
    const currentRefs = refs[index]!;
    if (Array.isArray(row.items)) {
      projected.items = row.items.map((item) => projectItem(item, currentCardId, currentRefs, assets));
    }
    if (typeof row.request === "string") {
      const body = projectSourceBody(row.request, currentCardId, currentRefs);
      projected.request = body;
      if (currentRefs.size > 0) legacySources.push({
        rowIndex: index, field: "request", cardId: currentCardId, body, sourceIds: currentRefs,
      });
    }
    if (typeof row.body === "string" && row.format !== "html") {
      const body = projectSourceBody(row.body, currentCardId, currentRefs);
      projected.body = body;
      if (currentRefs.size > 0) legacySources.push({
        rowIndex: index, field: "body", cardId: currentCardId, body, sourceIds: currentRefs,
      });
    }
  });

  const locations = new Map<string, CardLegacyLocation>();
  for (const source of legacySources) {
    for (const location of collectCardLegacyLocations({
      body: source.body,
      format: "markdown",
      allowedOrigins,
    })) {
      locations.set(cardLegacyLocationKey(location), location);
    }
  }
  return { locations: [...locations.values()], project };

  function project(aliases: ReadonlyMap<string, LegacyAliasProjection>) {
    const result = projectedRows.map(row => ({ ...row }));
    for (const source of legacySources) {
      result[source.rowIndex]![source.field] = rewriteMarkdownLegacySourceUrls(source.body, (location) => {
        const alias = aliases.get(cardLegacyLocationKey(location));
        if (alias?.availability !== "resolved" || typeof alias.assetId !== "string"
          || !source.sourceIds.has(alias.assetId)) return null;
        return "/api/attachments/" + encodeURIComponent(alias.assetId) + "/content?context_type=card&context_id=" +
          encodeURIComponent(source.cardId);
      }, allowedOrigins);
    }
    return result as T[];
  }
}

export async function loadAttachmentAssets(
  sql: RepositorySql,
  ids: Iterable<string>,
): Promise<Map<string, AttachmentAssetRow>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const found = await attachmentAssetsQuery(sql, unique);
  return projectAttachmentAssets(found);
}

export function projectAttachmentAssets(found: readonly AssetProjectionRow[]) {
  const assets = new Map<string, AttachmentAssetRow>();
  for (const row of found) {
    assets.set(row.id, {
      id: row.id,
      storageKey: "",
      storagePurpose: "attachment",
      storageEndpoint: null,
      storageBucket: null,
      ownerKind: null,
      ownerKey: null,
      registrationScope: null,
      sourceSessionId: null,
      originalName: row.original_name,
      mimeType: row.mime_type,
      byteSize: Number(row.byte_size),
      width: row.width,
      height: row.height,
      durationSeconds: row.duration_seconds,
      checksumSha256: row.checksum_sha256,
      uploadStatus: row.upload_status === "committed" ? "committed" : "pending",
    });
  }
  return assets;
}

/**
 * 카드 질문 행을 호환 DTO 꼴로 투영한다. options는 label 배열(옛 NULL은 NULL 유지),
 * optionDetails는 정규화 배열(NULL은 []), kind NULL은 choice, revision NULL은 1,
 * attachments NULL은 []이다. 첨부는 확인 항목 증거와 같은 투영을 쓴다.
 */
export async function projectCardQuestionRows<T extends Record<string, unknown>>(
  sql: RepositorySql,
  rows: readonly T[],
  cardId?: string,
): Promise<T[]> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!Array.isArray(row.attachments)) continue;
    for (const attachment of row.attachments) {
      const id = questionAttachmentId(attachment);
      if (id !== undefined) ids.add(id);
    }
  }
  const previewKeys = rows.flatMap(row =>
    row.session_id === null && row.revision === 1 && typeof row.id === "string" ? ["ask-preview:" + row.id] : []);
  const previewRows = previewKeys.length ? await answerPreviewsQuery(sql, previewKeys) : [];
  const previews = projectAnswerPreviews(previewRows);
  return questionsFromFacts(rows, await loadAttachmentAssets(sql, ids), previews, cardId);
}

export function questionsFromFacts<T extends Record<string, unknown>>(
  rows: readonly T[], assets: ReadonlyMap<string, AttachmentAssetRow>, previews: ReadonlySet<string>, cardId?: string,
): T[] {
  return rows.map((row) => {
    const rowCardId = cardId ?? stringValue(row.card_id);
    return {
      ...row,
      ...(typeof row.id === "string" && previews.has(row.id) && { answer_preview: true }),
      options: cardQuestionOptionLabels(row.options),
      option_details: normalizeCardQuestionOptions(row.options),
      kind: row.kind === "request" ? "request" : "choice",
      attachments: projectQuestionAttachments(row.attachments, rowCardId, assets),
      revision: typeof row.revision === "number" ? row.revision : 1,
    };
  }) as T[];
}

function projectQuestionAttachments(
  value: unknown,
  cardId: string | undefined,
  assets: ReadonlyMap<string, AttachmentAssetRow>,
): CardQuestionAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    if (!isRecord(entry) || (entry.type !== "image" && entry.type !== "link") || typeof entry.label !== "string")
      return entry as CardQuestionAttachment;
    const attachmentId = stringValue(entry.attachment_id);
    if (attachmentId !== undefined && cardId !== undefined)
      return projectEvidence(entry.type, entry.label, attachmentId, cardId, assets.get(attachmentId)) as CardQuestionAttachment;
    if (typeof entry.url === "string") return { type: entry.type, label: entry.label, url: entry.url };
    return entry as CardQuestionAttachment;
  });
}

function questionAttachmentId(value: unknown): string | undefined {
  return isRecord(value) ? stringValue(value.attachment_id) : undefined;
}

export function cardLegacyLocationKey(location: CardLegacyLocation): string {
  return `${location.nodeId}\u0000${location.path}`;
}

async function readCardLegacyAliases(
  sql: RepositorySql,
  locations: readonly CardLegacyLocation[],
): Promise<Map<string, LegacyAliasProjection>> {
  if (locations.length === 0) return new Map();
  const rows = await legacyAliasesQuery(sql, locations);
  return projectLegacyAliases(rows);
}

type AliasRow = { node_id: unknown; normalized_path: unknown; asset_id: unknown; availability: unknown };

export function projectLegacyAliases(rows: readonly AliasRow[]) {
  const aliases = new Map<string, LegacyAliasProjection>();
  for (const row of rows) {
    if (typeof row.node_id !== "string" || typeof row.normalized_path !== "string") continue;
    aliases.set(cardLegacyLocationKey({ nodeId: row.node_id, path: row.normalized_path }), {
      assetId: row.asset_id,
      availability: row.availability,
    });
  }
  return aliases;
}

function projectItem(
  item: unknown,
  cardId: string,
  refs: ReadonlySet<string>,
  assets: ReadonlyMap<string, AttachmentAssetRow>,
): unknown {
  if (!isRecord(item)) return item;
  const project = (evidence: unknown[]) => evidence.map((entry) => {
      if (!isRecord(entry)
        || (entry.type !== "image" && entry.type !== "link")
        || typeof entry.label !== "string"
        || typeof entry.attachment_id !== "string"
        || !refs.has(entry.attachment_id)) return entry;
      return projectEvidence(entry.type, entry.label, entry.attachment_id, cardId, assets.get(entry.attachment_id));
    });
  return {
    ...item,
    ...(Array.isArray(item.evidence) ? { evidence: project(item.evidence) } : {}),
    ...(Array.isArray(item.revisions) ? { revisions: item.revisions.map(revision => isRecord(revision)
      ? { ...revision, ...(Array.isArray(revision.evidence) ? { evidence: project(revision.evidence) } : {}) } : revision) } : {}),
  };
}

export function projectEvidence(
  type: "image" | "link",
  label: string,
  attachmentId: string,
  cardId: string,
  asset: AttachmentAssetRow | undefined,
): CardAssetEvidenceView {
  const readContext = { type: "card" as const, id: cardId };
  if (asset === undefined) {
    return {
      type, label, url: "", attachment_id: attachmentId, read_context: readContext,
      availability: "missing", previewUrl: null, originalUrl: "", posterUrl: null, durationMs: null,
    };
  }
  if (asset.uploadStatus !== "committed") {
    return {
      type, label, url: "", attachment_id: attachmentId, read_context: readContext,
      availability: "unavailable", previewUrl: null, originalUrl: "", posterUrl: null, durationMs: null,
    };
  }

  const descriptor = projectAttachmentDescriptor(asset);
  const urls = cardAttachmentUrls(cardId, attachmentId, descriptor);
  return {
    type, label, url: type === "image" ? urls.previewUrl ?? urls.originalUrl : urls.originalUrl,
    attachment_id: attachmentId, descriptor, read_context: readContext,
    previewUrl: urls.previewUrl, originalUrl: urls.originalUrl,
    posterUrl: asset.mimeType.toLowerCase().startsWith("video/") ? urls.originalUrl.replace("&download=true", "&variant=poster") : null,
    durationMs: asset.mimeType.toLowerCase().startsWith("video/") && asset.durationSeconds != null ? Math.round(asset.durationSeconds * 1000) : null,
  };
}

function projectSourceBody(body: string, cardId: string, refs: ReadonlySet<string>): string {
  const eligibleIds = new Set(cardAttachmentIdLinks(body).filter((id) => refs.has(id)));
  if (eligibleIds.size === 0) return body;
  let fence: string | null = null;
  return body.split("\n").map((line) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (marker?.[1]) {
        fence = marker[1][0]!;
        return line;
      }
      return rewriteMarkdownLine(line, cardId, eligibleIds);
    }
    if (marker?.[1] && marker[1][0] === fence) fence = null;
    return line;
  }).join("\n");
}

function rewriteMarkdownLine(line: string, cardId: string, ids: ReadonlySet<string>): string {
  const rewrite = (raw: string): string => {
    const wrapped = raw.startsWith("<") && raw.endsWith(">");
    const value = wrapped ? raw.slice(1, -1) : raw;
    const hash = value.indexOf("#");
    const withoutHash = hash < 0 ? value : value.slice(0, hash);
    const query = withoutHash.indexOf("?");
    const path = query < 0 ? withoutHash : withoutHash.slice(0, query);
    const match = /^\/api\/attachments\/([A-Za-z0-9_-]+)\/content$/.exec(path);
    if (!match || !ids.has(match[1]!)) return raw;
    const content = "/api/attachments/" + encodeURIComponent(match[1]!) + "/content?context_type=card&context_id=" + encodeURIComponent(cardId);
    return wrapped ? `<${content}>` : content;
  };

  // Same destination grammar as the source-ref validator (card_attachment_refs
  // sourceTargets): an inline link may carry a title before ")", so the
  // closing paren is not part of the match.
  return line
    .replace(/(!?\[[^\]\n]*\]\(\s*)(<[^<>\n]*>|[^()\s]+)/g,
      (_whole, prefix: string, destination: string) => prefix + rewrite(destination))
    .replace(/^([ \t]{0,3}\[[^\]\n]+\]:[ \t]*)(\S+)/,
      (_whole, prefix: string, destination: string) => prefix + rewrite(destination))
    .replace(/<([^<>\s]+)>/g,
      (_whole, destination: string) => `<${rewrite(destination)}>`);
}

function sourceBodies(row: Record<string, unknown>): { text: string; format?: string }[] {
  const bodies: { text: string; format?: string }[] = [];
  if (typeof row.request === "string") bodies.push({ text: row.request });
  if (typeof row.body === "string") bodies.push({
    text: row.body,
    ...(typeof row.format === "string" ? { format: row.format } : {}),
  });
  return bodies;
}

function evidenceOf(item: unknown): unknown[] {
  if (!isRecord(item)) return [];
  return [...(Array.isArray(item.evidence) ? item.evidence : []),
    ...(Array.isArray(item.revisions) ? item.revisions.flatMap(evidenceOf) : [])];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function attachmentAssetsQuery(sql: RepositorySql, unique: string[]) {
  return sql<AssetProjectionRow[]>`
    SELECT id,original_name,mime_type,byte_size,width,height,duration_seconds,checksum_sha256,upload_status
    FROM file_assets
    WHERE id=ANY(${unique}::text[])
  `;
}

export function answerPreviewsQuery(sql: RepositorySql, previewKeys: string[]) {
  return sql<{ id: string }[]>`
    SELECT payload_json->>'question_id' AS id FROM folder_operations
    WHERE target_kind='card' AND actor_kind='system' AND operation_type='ask_card_question'
      AND idempotency_key=ANY(${sql.array(previewKeys)}::text[]) AND payload_json ? 'previous'
  `;
}

export function legacyAliasesQuery(sql: RepositorySql, locations: readonly CardLegacyLocation[]) {
  return sql<AliasRow[]>`
    SELECT aliases.node_id, aliases.normalized_path, aliases.asset_id, aliases.availability
    FROM attachment_legacy_aliases AS aliases
    JOIN unnest(${locations.map((location) => location.nodeId)}::text[],
                ${locations.map((location) => location.path)}::text[])
      AS requested(node_id, normalized_path)
      ON requested.node_id = aliases.node_id
     AND requested.normalized_path = aliases.normalized_path
  `;
}

export function projectAnswerPreviews(rows: readonly { id: string }[]) {
  return new Set(rows.map(row => row.id));
}
