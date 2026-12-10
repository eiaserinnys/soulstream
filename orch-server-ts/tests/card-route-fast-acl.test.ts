import { describe, expect, it, vi } from "vitest";
import type { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { mutateCardRouteBody, readCardRouteBody, type CardRouteBodyOptions } from "../src/cards/card_route_body.js";

type Meta = { id: string; folder_id: string; assignee_session_id: string | null; node_id: string | null };

function harness(meta: Partial<Meta> = {}, restricted: readonly string[] | null = null) {
  const card: Meta = { id: "card-1", folder_id: "folder-1", assignee_session_id: "assignee", node_id: "node-card", ...meta };
  const mutationResult = { snapshot: { folder: { id: "folder-1" }, card: null }, operation: null, idempotent: false };
  const service = {
    getCard: vi.fn(async (): Promise<unknown> => { throw new Error("full card detail must not be read"); }),
    getCardAccessMeta: vi.fn(async (cardId: string) => cardId === card.id ? card : null),
    getCardPrimarySession: vi.fn(async () => ({ session_id: "primary", node_id: "node-primary" })),
    setCardStatus: vi.fn(async () => mutationResult),
    moveCard: vi.fn(async () => mutationResult),
    addComment: vi.fn(async (input: Record<string, unknown>) => ({ id: "comment-1", body: input.body })),
    projectCards: vi.fn(async (cards: unknown[]) => cards),
  };
  const listFolders = vi.fn(async () => [{ id: "folder-1" }, { id: "folder-2" }]);
  const resolveAccess = vi.fn(async () => restricted === null
    ? { restricted: false, allowedFolderIds: [] }
    : { restricted: true, allowedFolderIds: [...restricted] });
  const options = {
    cardServiceProvider: async () => service as unknown as CardControlPlaneService,
    provider: { listFolders, listSessionAssignments: async () => ({}) },
  } as unknown as CardRouteBodyOptions;
  return { service, listFolders, resolveAccess, options };
}

const actor = () => ({ actorKind: "user" as const, actorUserId: "director", actorSessionId: "" });
const file = { name: "note.txt", mime: "text/plain", data_base64: "aGk=" };
const status = { status: "done", expectedVersion: 1, idempotencyKey: "status-1" };

describe("card mutation access check", () => {
  it("reads only the one-row access meta and loads folder access once", async () => {
    const h = harness();
    const result = await mutateCardRouteBody(h.options, "set_card_status", "card-1", status, h.resolveAccess, actor);
    expect(result.status).toBe(200);
    expect(h.service.getCard).not.toHaveBeenCalled();
    expect(h.service.getCardAccessMeta.mock.calls).toEqual([["card-1"]]);
    expect(h.service.getCardPrimarySession).not.toHaveBeenCalled();
    expect(h.listFolders).toHaveBeenCalledTimes(1);
    expect(h.resolveAccess).toHaveBeenCalledTimes(1);
  });

  it("checks both folders of a move with the same single folder load", async () => {
    const h = harness({}, ["folder-1"]);
    await expect(mutateCardRouteBody(h.options, "move_card", "card-1",
      { folderId: "folder-2", expectedVersion: 1, idempotencyKey: "move-1" }, h.resolveAccess, actor))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(h.service.moveCard).not.toHaveBeenCalled();
    expect(h.listFolders).toHaveBeenCalledTimes(1);
  });

  it("rejects a hidden folder and a missing card without writing", async () => {
    const hidden = harness({}, ["folder-2"]);
    await expect(mutateCardRouteBody(hidden.options, "set_card_status", "card-1", status, hidden.resolveAccess, actor))
      .rejects.toMatchObject({ statusCode: 403 });
    const missing = harness();
    await expect(mutateCardRouteBody(missing.options, "set_card_status", "gone", status, missing.resolveAccess, actor))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(hidden.service.setCardStatus).not.toHaveBeenCalled();
    expect(missing.service.setCardStatus).not.toHaveBeenCalled();
  });

  it.each([
    ["a comment without attachments", { assignee_session_id: null }, { body: "글" }, 0],
    ["an attachment the card itself can place", {}, { body: "글", attachments: [file] }, 0],
    ["an attachment on a card without an assignee", { assignee_session_id: null }, { body: "글", attachments: [file] }, 1],
  ])("looks up one linked session only when needed: %s", async (_name, meta, payload, lookups) => {
    const h = harness(meta);
    const upload = vi.fn(async () => ({ url: "/api/attachments/files?nodeId=n&path=p", name: file.name, mime: file.mime }));
    await mutateCardRouteBody(h.options, "add_card_comment", "card-1", { ...payload, idempotencyKey: "c-1" },
      h.resolveAccess, actor, undefined, undefined, upload);
    expect(h.service.getCard).not.toHaveBeenCalled();
    expect(h.service.getCardPrimarySession).toHaveBeenCalledTimes(lookups);
    expect(h.listFolders).toHaveBeenCalledTimes(1);
  });

  it("places an unassigned card attachment on its card node and primary session", async () => {
    const h = harness({ assignee_session_id: null });
    const upload = vi.fn(async () => ({ url: "/u", name: file.name, mime: file.mime }));
    await mutateCardRouteBody(h.options, "add_card_comment", "card-1", { body: "", attachments: [file], idempotencyKey: "c-2" },
      h.resolveAccess, actor, undefined, undefined, upload);
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({
      folderId: "folder-1", sessionId: "primary", nodeId: "node-card",
    }));
  });

  it("loads folder access once for a card read", async () => {
    const h = harness();
    h.service.getCard.mockResolvedValue({
      card: { id: "card-1", folder_id: "folder-1" }, reports: [], questions: [], comments: [], sessions: [],
      descendantSessions: [], notes: [], nowHistory: [], statusHistory: [],
    });
    await readCardRouteBody(h.options, "card-1", h.resolveAccess);
    expect(h.listFolders).toHaveBeenCalledTimes(1);
    expect(h.resolveAccess).toHaveBeenCalledTimes(1);
  });
});

it("checks progress access with one-row metadata and rejects a hidden folder",async()=>{
  const {default:Fastify}=await import("fastify");
  const {registerCardRoutes}=await import("../src/cards/card_routes.js");
  for(const restricted of [null,["folder-2"]] as const){
    const h=harness({},restricted);
    const getCardProgress=vi.fn(async()=>({cardId:"card-1",sessionIds:[],bundles:[]}));
    Object.assign(h.service,{getCardProgress});
    const app=Fastify();
    registerCardRoutes(app,{...h.options,accessProvider:{resolveAccess:h.resolveAccess}} as never);
    try{
      const response=await app.inject("/api/cards/card-1/progress");
      expect(response.statusCode).toBe(restricted?403:200);
      expect(h.service.getCard).not.toHaveBeenCalled();
      expect(h.service.getCardAccessMeta).toHaveBeenCalledWith("card-1");
      expect(getCardProgress).toHaveBeenCalledTimes(restricted?0:1);
    }finally{await app.close();}
  }
});
