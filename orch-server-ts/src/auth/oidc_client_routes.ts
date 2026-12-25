import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";
import type { createOidcClientRepository } from "./oidc_client_repository.js";

const registration = z.strictObject({
  name: z.string().trim().min(1),
  redirect_uris: z.array(z.string().refine(value => {
    if (!/^https:\/\/[^/?#@]+(?:[/?]|$)/.test(value) || /[\\\s#*\x00-\x1f\x7f]/.test(value)) return false;
    try {
      const url = new URL(value);
      return !url.username && !url.password && !url.hostname.includes("*");
    } catch { return false; }
  })).min(1),
  first_party: z.boolean(),
  enabled: z.boolean(),
  allowAdminDirectory: z.boolean(),
  allowAuditIngest: z.boolean(),
  allowMcp: z.boolean(),
  token_endpoint_auth_method: z.enum(["client_secret_basic", "client_secret_post"]),
});
const creation = registration.extend({
  enabled: registration.shape.enabled.default(true),
  allowMcp: registration.shape.allowMcp.default(false),
  allowAuditIngest: registration.shape.allowAuditIngest.default(false),
  allowAdminDirectory: registration.shape.allowAdminDirectory.default(false),
  token_endpoint_auth_method: registration.shape.token_endpoint_auth_method.default("client_secret_basic"),
});
const patch = registration.partial().refine(value => Object.keys(value).length > 0);
const base = "/api/admin/oidc-clients";
type Params = { Params: { id: string } };

export function registerClientRoutes(app: FastifyInstance, clients: ReturnType<typeof createOidcClientRepository>, admin: AdminAccessProvider) {
  app.get(base, async (request, reply) => {
    if (!await requireAdmin(request, reply, admin)) return reply;
    return { clients: await clients.list() };
  });
  app.post(base, async (request, reply) => {
    const actor = await requireAdmin(request, reply, admin);
    if (!actor) return reply;
    const input = creation.safeParse(request.body);
    if (!input.success) return reply.code(400).send();
    return reply.header("Cache-Control", "no-store").code(201).send(await clients.create(input.data, actor));
  });
  app.patch<Params>(base + "/:id", async (request, reply) => {
    const actor = await requireAdmin(request, reply, admin);
    if (!actor) return reply;
    const input = patch.safeParse(request.body);
    if (!input.success || !z.uuid().safeParse(request.params.id).success) return reply.code(400).send();
    return await clients.update(request.params.id, input.data, actor) ?? reply.code(404).send();
  });
  app.post<Params>(base + "/:id/rotate-secret", async (request, reply) => {
    const actor = await requireAdmin(request, reply, admin);
    if (!actor) return reply;
    if (!z.uuid().safeParse(request.params.id).success) return reply.code(400).send();
    reply.header("Cache-Control", "no-store");
    return await clients.rotate(request.params.id, actor) ?? reply.code(404).send();
  });
  app.delete<Params>(base + "/:id", async (request, reply) => {
    const actor = await requireAdmin(request, reply, admin);
    if (!actor) return reply;
    if (!z.uuid().safeParse(request.params.id).success) return reply.code(400).send();
    return reply.code(await clients.remove(request.params.id, actor) ? 204 : 404).send();
  });
}
