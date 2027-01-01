import { z } from "zod";
import { callAtomAsPerson, readAtomPageLinkAsPerson } from "../atom/atom_person_keys.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { readSteeringDeliveryInvokers } from "../session/steering_delivery_invoker.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { singleRunPerson } from "../session/single_run_person.js";
import { pageCall } from "./page_access.js";
import type { PageYjsService } from "./page_service.js";

type Dependencies = Parameters<typeof callAtomAsPerson>[0];
type Link = { page_id: string; block_id: string };
const reference = z.object({
  instance: z.literal("atom"), nodeId: z.string().trim().min(1),
  depth: z.number().int().min(1).max(5).default(3),
  limit: z.number().int().positive().optional(),
  mode: z.enum(["full", "titles", "index"]).optional(),
  titlesOnly: z.boolean().optional(),
});
const answer = z.object({
  isError: z.literal(false).optional(),
  content: z.array(z.object({ type: z.literal("text"), text: z.string().trim().min(1) })).min(1),
});

export async function readPageLinks(deps: Dependencies, service: PageYjsService, node: string,
  session: string, links: Link[], deliveryIds: readonly string[] = []) {
  // One deadline includes lock waits and first-use provisioning. Leave an ongoing
  // key transaction intact, but don't issue another compile after the deadline.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    return await Promise.race([
      readBatch(deps, service, node, session, links, deliveryIds, controller.signal),
      new Promise<never[]>(resolve => controller.signal.addEventListener("abort", () => resolve([]))),
    ]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function readBatch(deps: Dependencies, service: PageYjsService, node: string,
  session: string, links: Link[], deliveryIds: readonly string[], signal: AbortSignal) {
  const sql = await deps.sql();
  const [bound] = await sql`SELECT 1 FROM sessions WHERE session_id=${session} AND node_id=${node}`;
  if (!bound) return [];
  const invokers = await readSteeringDeliveryInvokers(sql as unknown as SqlClient, session, deliveryIds);
  const { access, runPeople, summaryRun, agentOwnerUserId } = await resolveAgentEffectivePermission(sql, session, undefined, invokers);
  const user = summaryRun ? agentOwnerUserId : singleRunPerson(runPeople);
  if (!access.restricted || !user) return [];
  const [member] = await sql`SELECT 1 FROM users WHERE id=${user} AND NOT disabled AND (${summaryRun} OR NOT is_admin) AND email <> 'owner@local'`;
  if (!member) return [];
  const permissions = await service.pageAccess();
  return pageCall.run({ access, email: null }, async () => {
    const results = [];
    for (const page of new Set(links.map(link => link.page_id))) {
      if (signal.aborted) return [];
      const [project] = await sql`SELECT 1 FROM folders WHERE project_page_id=${page}`;
      if (!project || !await permissions?.canReadContext(page)) continue;
      const { blocks } = await service.getPage(page);
      for (const link of links.filter(item => item.page_id === page)) {
        const block = blocks.find(b => b.id === link.block_id && b.page_id === page);
        if (block?.block_type !== "atom_ref") continue;
        const parsed = reference.safeParse(block.properties);
        if (!parsed.success) continue;
        const { nodeId, depth, mode, titlesOnly, limit } = parsed.data;
        const render = mode ?? (titlesOnly ? "titles" : "full");
        async function compile(level: number, titles: boolean) {
          if (signal.aborted || !user) return null;
          const args = { node_id: nodeId, depth: level, titles_only: titles, include_ids: true, max_chars: 50000,
            ...(limit === undefined ? {} : { limit }) };
          const output = summaryRun
            ? await readAtomPageLinkAsPerson(deps, user, args, signal)
            : await callAtomAsPerson(deps, user, "page_links", { name: "compile_subtree", arguments: args }, signal);
          // A helper failure applies to the batch. An invalid Atom answer affects only this link.
          if ("reason" in output) return null;
          return answer.safeParse(output.result).data?.content[0]?.text;
        }
        const root = await compile(render === "full" ? depth : 0, false);
        if (root === null) return [];
        if (!root) continue;
        const titles = render === "full" ? undefined : await compile(render === "index" ? 1 : depth, true);
        if (titles === null) return [];
        if (render !== "full" && !titles) continue;
        results.push({ ...link, node_id: nodeId, root, titles, mode: render });
      }
    }
    return results;
  });
}
