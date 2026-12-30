import { isDeepStrictEqual } from "node:util";
import { cardRulesSchema } from "../cards/state/card_rules.js";
import { z } from "zod";
import { cardOperationSchemas, executeCardOperation, type CardOperation } from "../cards/card_operations.js";
import type { CardControlPlaneService } from "../cards/card_control_plane_service.js";
import type { FolderActorParams } from "../cards/control_plane/card_types.js";
import type { FolderProjectIdentityService } from "./folder_project_identity_service.js";
import { serializeCardMutation, serializeCardRow, serializeFolderSnapshot, type FolderOutlinePageOptions } from "./folder_contracts.js";

export interface FolderOperationServices {
  cards: CardControlPlaneService;
  identity: Pick<FolderProjectIdentityService, "create" | "mutateFromFolder">;
}

const id = z.string().min(1);
const version = z.number().int().positive();
const mutation = z.object({ expectedVersion: version, idempotencyKey: id, reason: z.string().nullable().optional() });
const context = z.object({
  guidance: z.string(),
  atomReferences: z.array(z.object({
    instance: z.enum(["atom"]), nodeId: id, nodeTitle: z.string(),
    depth: z.number().int().nonnegative(), titlesOnly: z.boolean(), mode: z.enum(["full", "index", "titles"]).optional(), limit: z.number().int().positive().optional(),
  })),
  sessionDefaults: z.object({ agentId: id, nodeId: id, modelPreset: id.optional() }).optional(),
});

export const folderOperationSchemas = {
  create_folder: z.object({ name: id, parentFolderId: id.nullable().optional(), sortOrder: z.number().int().optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
    description: z.string().optional(), initialContext: context.optional(), idempotencyKey: id }),
  rename_folder: mutation.extend({ name: id.optional(), parentFolderId: id.nullable().optional(), confirmAccessLoss: z.boolean().optional(),
    sortOrder: z.number().int().optional(), settings: z.record(z.string(), z.unknown()).optional() }),
  archive_folder: mutation,
  unarchive_folder: mutation,
  set_folder_status: mutation.extend({ status: z.enum(["open", "completed"]) }),
  ...cardOperationSchemas,
} as const;
export type FolderOperation = keyof typeof folderOperationSchemas;

export async function executeFolderOperation(
  services: FolderOperationServices,
  operation: FolderOperation,
  body: unknown,
  scope: { folderId?: string; cardId?: string },
  actor: FolderActorParams,
  mayManageRules?: () => Promise<boolean>,
) {
  async function checkRules(settings?: Record<string,unknown>, previous?: Record<string,unknown>) {
    if (!settings || isDeepStrictEqual(settings.cardRules, previous?.cardRules)) return;
    const actorAllowed = (actor.actorKind === "user" && Boolean(actor.actorUserId))
      || (actor.actorKind === "agent" && Boolean(actor.actorSessionId));
    if (!actorAllowed || (mayManageRules && !await mayManageRules())) {
      throw Object.assign(new Error("Only folder managers can change card rules"), {statusCode:403});
    }
    if (settings.cardRules !== undefined) cardRulesSchema.parse(settings.cardRules);
  }
  if (operation in cardOperationSchemas) {
    return executeCardOperation(services.cards,operation as CardOperation,body,scope.cardId,actor);
  }
  const parsed = folderOperationSchemas[operation].strict().parse(body);
  if (operation === "create_folder") {
    const value = folderOperationSchemas.create_folder.parse(parsed);
    await checkRules(value.settings);
    const result = await services.identity.create({ ...value, actor: { ...actor, actorKind: actor.actorKind ?? "agent" } });
    return { folder: result.folder, operation: serializeCardRow(result.operation), idempotent: result.idempotent ?? false };
  }
  const folderId = id.parse(scope.folderId);
  if (folderId === "claude" || folderId === "llm") throw Object.assign(new Error("System folders cannot be changed"), { statusCode: 403 });
  const folder = await services.cards.getFolderRow(folderId);
  if (!folder) throw Object.assign(new Error("Folder not found"), { statusCode: 404 });
  if (operation === "rename_folder" || operation === "archive_folder" || operation === "unarchive_folder") {
    const value = folderOperationSchemas.rename_folder.parse(parsed);
    const { expectedVersion, idempotencyKey, reason, ...update } = value;
    await checkRules(update.settings, folder.settings);
    const result = await services.identity.mutateFromFolder({
      folderId, expectedVersion, idempotencyKey, reason, actor: { ...actor, actorKind: actor.actorKind ?? "agent" }, update,
      ...(operation !== "rename_folder" ? { archived: operation === "archive_folder" } : {}),
    });
    return { folder: result.folder, operation: serializeCardRow(result.operation), idempotent: result.idempotent ?? false };
  }
  const common={ ...actor,folderId };
  const result = await services.cards.setFolderStatus({
    ...common,
    ...folderOperationSchemas.set_folder_status.parse(parsed),
  });
  return serializeCardMutation(result);
}

export interface FolderSnapshotReadOptions {
  includeArchived?: unknown;
  limit?: unknown;
  cursor?: unknown;
  allowedFolderIds?: readonly string[] | null;
}

export async function readFolderSnapshot(
  service: CardControlPlaneService,
  folderId: string,
  cardId?: string,
  view?: string,
  includeCompleted = true,
  options: FolderSnapshotReadOptions = {},
) {
  z.enum(["full", "outline"]).parse(view ?? "full");
  const snapshot = await service.getFolder(folderId,includeCompleted,options.allowedFolderIds);
  if (!snapshot) throw Object.assign(new Error("Folder not found"), { statusCode: 404 });
  const outline = view === "outline";
  const directCard = Boolean(cardId);
  const page = outline && !directCard ? normalizeFolderOutlineOptions(options) : undefined;
  return serializeFolderSnapshot(snapshot, cardId, outline, page);
}

function normalizeFolderOutlineOptions(options: FolderSnapshotReadOptions): FolderOutlinePageOptions {
  const includeArchived = z.union([
    z.boolean(),
    z.enum(["true", "false"]).transform(value => value === "true"),
  ]).default(false).parse(options.includeArchived);
  const limit = z.coerce.number().int().min(1).max(50).default(20).parse(options.limit);
  const cursor = z.string().regex(/^\d+$/).default("0").parse(options.cursor);
  return { includeArchived, limit, offset: Number(cursor) };
}
