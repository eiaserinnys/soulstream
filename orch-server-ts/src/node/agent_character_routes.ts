import { readdir, realpath } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { isFile, safeFilePath, sendRevalidatedFile } from "../dashboard/static_files.js";
import { PRIVATE_NO_CACHE, sendWithEtag, sha256Etag } from "../http/conditional_cache.js";

export type AgentCharacterRouteOptions = { readonly directory: string | null };

export const agentCharacterRouteAuthRequirements = {
  "GET /api/agent-characters": true,
  "GET /api/agent-characters/:agent_id/*": true,
} as const;

function validAgentId(id: string): boolean {
  return id !== "." && id !== ".." && id.length > 0 && !/[\/\\\0]/.test(id);
}

async function characterDirectory(root: string, id: string): Promise<string | undefined> {
  if (!validAgentId(id)) return undefined;
  try {
    const realRoot = await realpath(root);
    const agentRoot = await realpath(resolve(realRoot, id));
    return agentRoot.startsWith(`${realRoot}${sep}`) ? agentRoot : undefined;
  } catch {
    return undefined;
  }
}

export function registerAgentCharacterRoutes(app: FastifyInstance, options: AgentCharacterRouteOptions): void {
  app.get("/api/agent-characters", async (request, reply) => {
    const characters: { agent_id: string; base_url: string; motion: boolean }[] = [];
    if (options.directory) {
      let entries: Dirent[];
      try { entries = await readdir(options.directory, { withFileTypes: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        entries = [];
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory()) continue;
        const root = await characterDirectory(options.directory, entry.name);
        if (root === undefined || !(await isFile(resolve(root, "still.png")))) continue;
        characters.push({ agent_id: entry.name, base_url: `/api/agent-characters/${encodeURIComponent(entry.name)}`, motion: await isFile(resolve(root, "index.html")) });
      }
    }
    const body = JSON.stringify({ characters });
    return sendWithEtag(request, reply, { etag: sha256Etag(body), cacheControl: PRIVATE_NO_CACHE, contentType: "application/json; charset=utf-8", body });
  });

  app.get<{ Params: { agent_id: string; "*": string } }>("/api/agent-characters/:agent_id/*", async (request, reply) => {
    const root = options.directory && await characterDirectory(options.directory, request.params.agent_id);
    const candidate = root && safeFilePath(root, request.params["*"]);
    if (!root || !candidate || !(await isFile(candidate))) return reply.code(404).send({ detail: "Not Found" });
    const file = await realpath(candidate);
    if (!file.startsWith(`${root}${sep}`)) return reply.code(404).send({ detail: "Not Found" });
    return sendRevalidatedFile(request, reply, file);
  });
}
