import { describe, expect, it } from "vitest";

import {
  createApp,
  parseOrchServerConfig,
  type NodeAgentProfileProvider,
  type NodePortraitRequestOptions,
} from "../src/index.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

describe("node agent profile route proxy headers", () => {
  it("passes request auth headers to the portrait provider but not to context previews", async () => {
    const calls: NodePortraitRequestOptions[] = [];
    const previewExtraArgs: unknown[][] = [];
    const provider: NodeAgentProfileProvider = {
      async listAgentProfiles() {
        return {};
      },
      async getUserPortrait(_nodeId, options) {
        calls.push(options ?? {});
        return { status: "missing" };
      },
      async previewAgentContext(_nodeId, _input, ...extra) {
        previewExtraArgs.push(extra);
        return { manifest: { sources: [] } };
      },
    };
    const app = createApp({ config, nodeAgentProfileRoutes: { provider } });

    for (const url of [
      "/api/nodes/node-a/user/portrait",
    ]) {
      await app.inject({
        method: "GET",
        url,
        headers: {
          authorization: "Bearer caller-token",
          cookie: "session=abc",
        },
      });
    }

    await app.inject({
      method: "POST",
      url: "/api/nodes/node-a/agents/context-preview",
      payload: { atom_contexts: [] },
      headers: {
        authorization: "Bearer caller-token",
        cookie: "session=abc",
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers).toEqual(
      expect.objectContaining({
        authorization: "Bearer caller-token",
        cookie: "session=abc",
      }),
    );
    expect(previewExtraArgs).toEqual([[]]);
    await app.close();
  });
});
