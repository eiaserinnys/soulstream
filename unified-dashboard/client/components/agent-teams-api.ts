export interface Place {
  id?: string;
  agentId: string | null;
  agentName?: string | null;
  isLead: boolean;
  roleCardNodeId: string | null;
  modelPreset: string | null;
}
export function displayPlaces(members: Place[]) {
  return members.map((member, index) => ({ member, index }))
    .sort((a, b) => Number(b.member.isLead) - Number(a.member.isLead));
}

export interface Team {
  id: string;
  name: string;
  description: string;
  revision: string;
  ownerUserId: string | null;
  isOwn: boolean;
  level: "view" | "use" | "edit" | "manage";
  members: Place[];
}
export interface StartProblem {
  code: "team_use" | "folder_edit" | "lead_missing" | "lead_empty" | "place_empty" |
    "agent_use" | "agent_owner_left" | "lead_preset_required" | "preset_missing" | "preset_use";
  placeId?: string;
  modelPreset?: string;
}
export class TeamError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super("Team request failed");
  }
}
export function teamApi(request: typeof fetch, nodeId?: string) {
  async function send(path: string, method: string, body?: unknown) {
    const response = await request("/api/agent-teams" + path, {
      method,
      ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok && !(path.endsWith("/start") && response.status < 500 &&
      (Array.isArray(data?.problems) || (data?.card && typeof data.reason === "string")))) {
      throw new TeamError(response.status, data?.code ?? data?.message);
    }
    return data;
  }
  return {
    async list(): Promise<Team[]> {
      return (await send("", "GET")).teams;
    },
    save(team: Team, shared: boolean): Promise<Team> {
      const { id, revision, name, description, members } = team;
      return send(id ? "/" + id : "", id ? "PUT" : "POST", {
        name, description, nodeId, ...(id ? { revision } : { shared }),
        members: members.map(({ id, agentId, isLead, roleCardNodeId, modelPreset }) =>
          ({ id, agentId, isLead, roleCardNodeId, modelPreset })),
      });
    },
    remove: (id: string) => send("/" + id, "DELETE"),
    async check(id: string, folderId: string): Promise<StartProblem[]> {
      return (await send("/" + id + "/check", "POST", { folderId, nodeId })).problems;
    },
    start(id: string, body: { folderId: string; title: string; request: string; idempotencyKey: string }):
      Promise<{ problems: StartProblem[] } | { card: { id: string }; reason?: string }> {
      return send("/" + id + "/start", "POST", { ...body, nodeId });
    },
  };
}
