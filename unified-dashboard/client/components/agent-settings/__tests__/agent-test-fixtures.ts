import { flushSync } from "react-dom";
import { vi } from "vitest";

import { buildAgentPortraitDictionary, useAgentPortraitStore } from "@seosoyoung/soul-ui";

import { jsonResponse } from "../../../tests/dom_test_helpers";
import { settle, type EditorCall } from "./agent-test-support";

export const sampleContext = {
  node_id: "11111111-2222-3333-4444-555555555555",
  mode: "full",
  depth: 2,
  applies_when: {
    source: ["browser", "agent"],
    future_field: ["keep-me"],
  },
};

export const profile = {
  agent_id: "agent-s",
  name: "새마음",
  context_bundles: [] as string[],
  atom_contexts: [sampleContext],
  effective_atom_contexts: [sampleContext],
  default_preset: "codex-sol",
  aliases: [{ id: "soy", default_preset: "codex-terra" }],
  has_portrait: false,
  portrait: null,
  version: 3,
  created_at: "2026-08-07T00:00:00.000Z",
  updated_at: "2026-08-07T00:00:00.000Z",
};

function bundle(bundle_id: string, description: string, context: Record<string, unknown>, version = 1) {
  return {
    bundle_id,
    description,
    atom_contexts: [context],
    version,
    created_at: "2026-09-28T00:00:00.000Z",
    updated_at: "2026-09-28T00:00:00.000Z",
  };
}

export const bundles = [
  bundle("common-rules", "공통 규칙", { node_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", mode: "index" }),
  bundle("coding", "코딩 지침", { node_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", mode: "full", depth: 3 }, 2),
  bundle("human-facing", "대화 지침", { node_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", mode: "titles" }),
  bundle("windows-host", "윈도우 노드", { node_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", mode: "index", applies_when: { os: ["windows"] } }),
];

export const bundledProfile = {
  ...profile,
  context_bundles: ["common-rules", "coding", "human-facing"],
  effective_atom_contexts: [...bundles.slice(0, 3).flatMap((bundle) => bundle.atom_contexts), ...profile.atom_contexts],
};

export const portraitProfile = {
  ...profile,
  has_portrait: true,
  portrait: { mime: "image/png", size: 12, sha256: "old-sha" },
};

export function portraitList(...entries: Array<[string, string]>) {
  return {
    portraits: entries.map(([agent_id, sha256]) => ({
      agent_id, sha256, mime: "image/png", byte_size: 12, updated_at: "2026-11-25T00:00:00.000Z",
      url: `/api/agent-portraits/${agent_id}?v=${sha256}`,
    })),
  };
}

export function loadPortraits(...entries: Array<[string, string]>) {
  useAgentPortraitStore.setState({
    loaded: true, etag: null, lastFetchedAt: 0,
    dictionary: buildAgentPortraitDictionary(portraitList(...entries)),
  });
}

export function previewFor(specs: Array<{ node_id: string }>) {
  return { manifest: { sources: specs.map(spec => ({ ...spec, status: "ok", chars: 345, token_estimate: 87 })) }, sections: specs.map((_, spec_index) => ({ spec_index, title: "운영 지침", markdown: "본문" })), assembled: "본문", atom_base_url: null };
}

export function assemblyRoutes({ url, body }: EditorCall) {
  if (url.endsWith("/agents")) return jsonResponse({ agents: [{ id: "agent-s", backend: "claude", source: "db" }] });
  if (url.includes("context-preview")) return jsonResponse(previewFor(body.atom_contexts));
  return undefined;
}

export const MCP_PREVIEW = { applied_mode: "local", applied_revision: 0, current_revision: 1, effective_backend: "sample", default_preset: null, isolation_enabled: false, normal: { runnable: true, servers: [] }, restricted: { runnable: true, servers: [] } };

export function mcpConfig(...nodeIds: string[]) {
  return { current_revision: 1, servers: [], profiles: [], secrets: [], bindings: [],
    managed_nodes: nodeIds.map((node_id) => ({ node_id, connected: true, central_sync_supported: true, applied_revision: 1, ack: null })) };
}

export function stubObjectUrl(url: string) {
  const createObjectURL = vi.fn(() => url);
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  });
  return { createObjectURL, revokeObjectURL };
}

export async function selectFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
}
