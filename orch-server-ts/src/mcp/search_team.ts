import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import { SERVICE_CALLER } from "../auth/service_caller.js";
import { teamSearch } from "../search/team_search.js";
import { identify } from "./identify.js";
import type { McpToolHandler } from "./types.js";

export const searchTeam: McpToolHandler = async (options, args, context) => {
  const deps = options.teamSearch;
  const session = context.callerSessionId;
  const provider = options.sessions?.cogito?.accessProvider;
  if (!deps || !session || !provider || context.principal !== "internal" || context.systemCaller)
    return errorResult("Team search requires an agent session");
  const deadline = Date.now() + 14000;
  const timeout = AbortSignal.timeout(14000);
  const signal = context.signal ? AbortSignal.any([timeout, context.signal]) : timeout;
  const access = await provider.resolveAccess(SERVICE_CALLER);
  return jsonResult(
    await teamSearch(
      deps,
      access,
      !access.restricted,
      String(args.query).trim(),
      Number(args.limit ?? 10),
      signal,
      deadline,
      () => identify(deps, session),
      session,
    ),
  );
};
