import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentProfileSchema } from "@soulstream/agent-profile-contract";
import { McpConfigService } from "../src/mcp_config_service.js";

import { makeTempDirSync } from "./helpers/temp_dir.js";

describe("McpConfigService always-load header", () => {
  let tempDir: string;
  let agentsConfigPath: string;

  beforeEach(() => {
    tempDir = makeTempDirSync("mcp-config-always-load-");
    agentsConfigPath = path.join(tempDir, "agents.yaml");
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function resolveServers(servers: Array<{ id: string }>, alwaysLoadTools?: string[]) {
    fs.writeFileSync(
      path.join(tempDir, "mcp-registry.yaml"),
      JSON.stringify({ servers }),
      "utf-8",
    );
    fs.writeFileSync(
      path.join(tempDir, "mcp-profiles.yaml"),
      JSON.stringify({
        profiles: [{ id: "profile-a", mcp_servers: servers.map((server) => server.id) }],
      }),
      "utf-8",
    );
    const agent = AgentProfileSchema.parse({
      id: "agent-a",
      name: "Agent A",
      backend: "claude",
      workspace_dir: "/virtual/a",
      mcp_profile: "profile-a",
      ...(alwaysLoadTools ? { always_load_tools: alwaysLoadTools } : {}),
    });
    return new McpConfigService({ agentsConfigPath }).resolveMcpProfile(agent)?.mcp_servers;
  }

  const remoteServer = {
    id: "remote-a",
    type: "streamable_http",
    url: "https://remote-a.example.test/mcp",
    headers: { h1: "v1" },
  };
  const soulstreamServer = {
    id: "soulstream",
    type: "streamable_http",
    url: "https://soulstream.example.test/mcp",
  };

  it("sends a remote server its always-load tool names and keeps existing headers", () => {
    const resolved = resolveServers([remoteServer, soulstreamServer], [
      "mcp__remote-a__tool_x",
      "mcp__remote-a__tool_y",
      "mcp__soulstream__some_tool",
    ]);

    expect(resolved).toEqual([
      {
        type: "streamable_http",
        name: "remote-a",
        url: "https://remote-a.example.test/mcp",
        headers: { h1: "v1", "x-mcp-always-load": "tool_x,tool_y" },
      },
      {
        type: "streamable_http",
        name: "soulstream",
        url: "https://soulstream.example.test/mcp",
      },
    ]);
  });

  it("leaves a stdio server unchanged", () => {
    const resolved = resolveServers(
      [{ id: "remote-a", type: "stdio", command: "node" } as { id: string }],
      ["mcp__remote-a__tool_x"],
    );

    expect(resolved).toEqual([{ type: "stdio", name: "remote-a", command: "node" }]);
  });

  it("leaves servers unchanged when the profile has no always-load entries", () => {
    expect(resolveServers([remoteServer])).toEqual([
      {
        type: "streamable_http",
        name: "remote-a",
        url: "https://remote-a.example.test/mcp",
        headers: { h1: "v1" },
      },
    ]);
  });
});
