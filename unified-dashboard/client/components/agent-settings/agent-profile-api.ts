import type { useTranslation } from "react-i18next";

import { profileBody, type AgentProfile, type ProfileDraft } from "../../../../packages/wire-schema/src/agent_profile";

export class VersionConflictError extends Error {}

type Translate = ReturnType<typeof useTranslation>["t"];

const PORTRAIT_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

interface PortraitItem {
  mime: string;
  byte_size: number;
  sha256: string;
}

export async function putProfile(draft: ProfileDraft, request: typeof fetch, t: Translate): Promise<AgentProfile> {
  const response = await request(profileUrl(draft.agent_id.trim()), {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profileBody(draft)),
  });
  const body = await responseJson(response);
  assertSaved(response, body, t("agents.profile.saveError"));
  return body as AgentProfile;
}

export async function deleteProfile(agentId: string, version: number, request: typeof fetch, t: Translate): Promise<void> {
  const response = await request(profileUrl(agentId), {
    method: "DELETE",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expected_version: version }),
  });
  if (!response.ok) assertSaved(response, await responseJson(response), t("agents.editor.deleteError"));
}

export async function putPortrait(agentId: string, file: File, request: typeof fetch, t: Translate): Promise<PortraitItem> {
  if (!PORTRAIT_MIMES.includes(file.type)) throw new Error(t("agents.portrait.invalidFormat"));
  const response = await request(`/api/agent-portraits/${encodeURIComponent(agentId)}`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data_base64: await fileBase64(file, t), mime: file.type }),
  });
  const body = await responseJson(response);
  if (!response.ok) throw new Error(responseMessage(body, t("agents.portrait.saveError")));
  return body as unknown as PortraitItem;
}

export async function deletePortrait(agentId: string, request: typeof fetch, t: Translate): Promise<void> {
  const response = await request(`/api/agent-portraits/${encodeURIComponent(agentId)}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (!response.ok) throw new Error(responseMessage(await responseJson(response), t("agents.portrait.deleteError")));
}

export function withPortrait(profile: AgentProfile, item: PortraitItem | null): AgentProfile {
  return {
    ...profile,
    has_portrait: item !== null,
    portrait: item === null ? null : { mime: item.mime, size: item.byte_size, sha256: item.sha256 },
  };
}

export function responseMessage(body: Record<string, any>, fallback: string): string {
  return typeof body.detail === "string"
    ? body.detail
    : typeof body.error?.message === "string"
      ? body.error.message
      : fallback;
}

export async function responseJson(response: Response): Promise<Record<string, any>> {
  try {
    return await response.json() as Record<string, any>;
  } catch {
    return {};
  }
}

function profileUrl(agentId: string): string {
  return `/api/agent-profiles/${encodeURIComponent(agentId)}`;
}

function assertSaved(response: Response, body: Record<string, any>, fallback: string) {
  if (response.status === 409 || body.code === "agent_profile_version_conflict") throw new VersionConflictError();
  if (!response.ok) throw new Error(responseMessage(body, fallback));
}

function fileBase64(file: File, t: Translate): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(t("agents.portrait.readError")));
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : "";
      resolve(value.includes(",") ? value.slice(value.indexOf(",") + 1) : value);
    };
    reader.readAsDataURL(file);
  });
}
