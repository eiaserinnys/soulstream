import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { z } from "zod";

import {
  CentralProfileRowSchema,
  type AgentProfileImportPlan,
  type CentralProfileRow,
  type CentralProfileState,
} from "./agent_profile_import.js";
import { RuntimeAgentProfileSchema } from "./agent_profile_schema.js";

export type CentralConnection = {
  readonly baseUrl: string;
  readonly token: string | undefined;
  readonly nodeId: string;
  readonly fetch: typeof globalThis.fetch;
};

const RuntimeListSchema = z.object({ profiles: z.array(RuntimeAgentProfileSchema) });
const ProfileListSchema = z.object({ profiles: z.array(z.object({ agent_id: z.string().min(1) }).passthrough()) });
const PROFILES_PATH = "/api/agent-profiles";

export async function readCentralProfileState(
  central: CentralConnection,
  profiles: readonly AgentProfile[],
): Promise<CentralProfileState> {
  const runtime = RuntimeListSchema.parse(await readJson(central, `${PROFILES_PATH}/runtime`));
  const rows = new Map<string, CentralProfileRow>();
  const portraitIds = new Set<string>();
  for (const profile of profiles) {
    const response = await send(central, profilePath(profile.id));
    const row = response.status === 404 ? null : CentralProfileRowSchema.parse(await parse(response));
    if (row) rows.set(profile.id, row);
    if (row ? row.has_portrait : profile.portrait_path && await readPortrait(central, profile.id)) {
      portraitIds.add(profile.id);
    }
  }
  return { overlays: runtime.profiles, rows, portraitIds };
}

export async function backupCentralProfiles(central: CentralConnection, backupDir: string): Promise<string> {
  const directory = join(backupDir, new Date().toISOString().replaceAll(":", "-"));
  await mkdir(join(directory, "profiles"), { recursive: true });
  await mkdir(join(directory, "portraits"), { recursive: true });
  const list = ProfileListSchema.parse(await readJson(central, PROFILES_PATH));
  await writeFile(join(directory, "list.json"), JSON.stringify(list, null, 2));
  for (const { agent_id: agentId } of list.profiles) {
    const fileName = encodeURIComponent(agentId);
    const row = await readJson(central, profilePath(agentId));
    await writeFile(join(directory, "profiles", `${fileName}.json`), JSON.stringify(row, null, 2));
    const portrait = await readPortrait(central, agentId);
    if (portrait) {
      await writeFile(join(directory, "portraits", `${fileName}.${portrait.extension}`), portrait.body);
    }
  }
  return directory;
}

export async function applyAgentProfileImportPlan(
  central: CentralConnection,
  plan: AgentProfileImportPlan,
): Promise<void> {
  for (const entry of plan.entries) {
    if (Object.keys(entry.fields).length > 0 || entry.addedBinding) {
      await readJson(central, profilePath(entry.agentId), {
        ...entry.fields,
        ...(entry.addedBinding ? { node_bindings: entry.nodeBindings } : {}),
        expected_version: entry.expectedVersion,
      });
    }
    if (entry.portrait) {
      await readJson(central, `${profilePath(entry.agentId)}/portrait`, {
        data_base64: entry.portrait.dataBase64,
        mime: entry.portrait.mime,
        sha256: entry.portrait.sha256,
      });
    }
  }
}

function profilePath(agentId: string): string {
  return `${PROFILES_PATH}/${encodeURIComponent(agentId)}`;
}

async function readPortrait(central: CentralConnection, agentId: string) {
  const response = await send(central, `${profilePath(agentId)}/portrait`);
  if (response.status === 204) return null;
  if (!response.ok) await parse(response);
  const extension = response.headers.get("content-type")?.split("/")[1]?.split(";")[0] ?? "bin";
  return { extension, body: Buffer.from(await response.arrayBuffer()) };
}

async function readJson(central: CentralConnection, path: string, putBody?: unknown): Promise<unknown> {
  return parse(await send(central, path, putBody));
}

function send(central: CentralConnection, path: string, putBody?: unknown): Promise<Response> {
  return central.fetch(`${central.baseUrl}${path}`, {
    method: putBody === undefined ? "GET" : "PUT",
    headers: {
      "x-soulstream-node-id": central.nodeId,
      ...(central.token ? { authorization: `Bearer ${central.token}` } : {}),
      ...(putBody === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(putBody === undefined ? {} : { body: JSON.stringify(putBody) }),
  });
}

async function parse(response: Response): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`${response.url} returned HTTP ${response.status}: ${await response.text()}`);
  }
  return response.json();
}
